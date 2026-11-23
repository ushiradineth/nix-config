"""Read-only OpenWrt health checks, VictoriaMetrics samples, and ntfy transitions."""

import argparse
import json
import logging
import os
from pathlib import Path
import time
import urllib.request


class RpcError(RuntimeError):
    pass


def request(url, data=None, headers=None):
    req = urllib.request.Request(url, data=data, headers=headers or {})
    with urllib.request.urlopen(req, timeout=3) as response:
        return response.read()


class Router:
    def __init__(self, config):
        self.url = config["routerUrl"]
        self.session = "0" * 32
        password = Path(config["passwordFile"]).read_text().strip()
        login = self.call("session", "login", {
            "username": config["username"], "password": password, "timeout": 120,
        })
        self.session = login["ubus_rpc_session"]

    def call(self, obj, method, args=None):
        payload = {"jsonrpc": "2.0", "id": 1, "method": "call",
                   "params": [self.session, obj, method, args or {}]}
        result = json.loads(request(self.url, json.dumps(payload).encode(),
                                    {"Content-Type": "application/json"}))
        values = result.get("result", [])
        if result.get("error") or len(values) != 2 or values[0] != 0:
            # Responses may contain session credentials; never log the payload.
            raise RpcError(f"RPC {obj}.{method} failed")
        return values[1]

    def read(self, path):
        return self.call("file", "read", {"path": path})["data"]


def cpu_counters(text):
    lines = text.splitlines()
    if not lines or not lines[0].startswith("cpu "):
        raise ValueError("Invalid CPU counters")
    values = [int(value) for value in lines[0].split()[1:9]]
    if not lines[0].startswith("cpu ") or len(values) != 8:
        raise ValueError("Invalid CPU counters")
    count = sum(line.split()[0][3:].isdigit() for line in lines if line.startswith("cpu"))
    return sum(values), values[3] + values[4], count


def derive(sample, previous):
    """Only calculate rates across two fresh samples from the same boot."""
    if not previous or sample["boot_id"] != previous.get("boot_id"):
        return sample
    elapsed = sample["observed_at"] - previous["observed_at"]
    if not 20 <= elapsed <= 180:
        return sample
    total = sample["cpu_total"] - previous["cpu_total"]
    idle = sample["cpu_idle"] - previous["cpu_idle"]
    if total > 0 and 0 <= idle <= total:
        sample["cpu_percent"] = 100 * (1 - idle / total)
    for direction in ("rx", "tx"):
        delta = sample[f"wan_{direction}_bytes"] - previous[f"wan_{direction}_bytes"]
        if delta >= 0:
            sample[f"wan_{direction}_bps"] = delta * 8 / elapsed
    return sample


def vpn_policy(policies, collector_mac):
    selected = [policy for name, policy in policies.items()
                if name.startswith("shuwrt_") and policy.get("interface") == "wgmullvad"]
    collector = any(collector_mac.lower() in policy.get("src_addr", "").lower().split()
                    for policy in selected)
    return bool(selected), collector


def collect(router, config, previous, now):
    info = router.call("system", "info")
    total, idle, cpus = cpu_counters(router.read("/proc/stat"))
    wan = router.call("network.device", "status", {"name": config["wanDevice"]})
    vpn = router.call("network.interface.wgmullvad", "status")
    policies = router.call("uci", "get", {"config": "pbr", "type": "policy"}).get("values", {})
    collector_mac = Path(f"/sys/class/net/{config['collectorInterface']}/address").read_text().strip()
    vpn_expected, verify_exit = vpn_policy(policies, collector_mac)
    memory, root = info["memory"], info["root"]
    sample = {
        "observed_at": now, "boot_id": router.read("/proc/sys/kernel/random/boot_id").strip(),
        "uptime": info["uptime"], "cpu_total": total, "cpu_idle": idle, "cpus": cpus,
        "load5": info["load"][1] / 65536,
        "memory_available": memory["available"], "memory_total": memory["total"],
        "memory_available_percent": memory["available"] / memory["total"] * 100,
        "flash_available": root["avail"] * 1024, "flash_total": root["total"] * 1024,
        "wan_up": wan["up"], "wan_rx_bytes": wan["statistics"]["rx_bytes"],
        "wan_tx_bytes": wan["statistics"]["tx_bytes"], "vpn_up": vpn["up"],
        "vpn_expected": vpn_expected, "verify_collector_exit": verify_exit,
    }
    try:
        sample["temperature_c"] = int(router.read("/sys/class/thermal/thermal_zone0/temp")) / 1000
    except (RpcError, ValueError, OSError, KeyError):
        pass  # Temperature is optional; CPU/RAM checks must still run.
    return derive(sample, previous)


class Alerts:
    def __init__(self, state, send, now):
        self.state, self.send, self.now = state, send, now

    def check(self, key, bad, message, hold=300, recover=120):
        alert = self.state.setdefault(key, {"active": False})
        if bad is None:
            alert.pop("bad_since", None)
            alert.pop("good_since", None)
            return
        if bad:
            alert.pop("good_since", None)
            since = alert.setdefault("bad_since", self.now)
            if self.now - since >= hold and (
                not alert["active"] or self.now - alert.get("last_sent", 0) >= 21600
            ):
                self.send(f"shuwrt: {key}", message, "high")
                alert.update(active=True, last_sent=self.now)
        else:
            alert.pop("bad_since", None)
            since = alert.setdefault("good_since", self.now)
            if alert["active"] and self.now - since >= recover:
                self.send(f"shuwrt: {key} recovered", message, "default")
                alert.update(active=False, last_sent=self.now)


def evaluate(sample, state, config, send, now):
    alerts = Alerts(state.setdefault("alerts", {}), send, now)
    alerts.check("router health", sample is None,
                 "Router health unavailable: check LAN connectivity and the read-only RPC account."
                 if sample is None else "Router health polling is working again.", hold=120)
    if sample is None:
        for key in ("CPU", "RAM", "flash", "temperature", "WAN", "Mullvad"):
            alerts.check(key, None, "")
        return
    limits = config["thresholds"]
    active = lambda key: state["alerts"].get(key, {}).get("active", False)
    cpu = sample.get("cpu_percent")
    alerts.check("CPU", None if cpu is None else cpu > limits["cpuPercent"] - (10 if active("CPU") else 0),
                 f"CPU {cpu:.1f}% (sustained check)." if cpu is not None else "")
    available = sample["memory_available_percent"]
    alerts.check("RAM", available < limits["memoryAvailablePercent"] + (5 if active("RAM") else 0),
                 f"RAM available {available:.1f}% ({sample['memory_available'] / 1048576:.1f} MiB).")
    flash = sample["flash_available"] / 1048576
    alerts.check("flash", flash < limits["flashAvailableMiB"] + (4 if active("flash") else 0),
                 f"Writable flash available {flash:.1f} MiB.", hold=180)
    temp = sample.get("temperature_c")
    alerts.check("temperature", None if temp is None else temp > limits["temperatureC"] - (5 if active("temperature") else 0),
                 f"Router temperature {temp:.1f} C." if temp is not None else "")
    alerts.check("WAN", not sample["wan_up"],
                 "WAN interface is down." if not sample["wan_up"] else "WAN interface is up.", hold=120)
    vpn_bad = False
    if sample["vpn_expected"]:
        vpn_bad = not sample["vpn_up"]
        if sample["verify_collector_exit"]:
            vpn_bad = vpn_bad or not state.get("vpn_ok", False)
    alerts.check("Mullvad", vpn_bad,
                 "Mullvad interface or shupi's Singapore exit check is failing."
                 if vpn_bad else "Mullvad interface and expected Singapore exit checks are healthy.", hold=120)


def metrics(sample, state, now):
    values = {"up": int(sample is not None), "sample_timestamp_seconds": now}
    if sample:
        values.update({
            "uptime_seconds": sample["uptime"], "load5": sample["load5"],
            "memory_available_bytes": sample["memory_available"],
            "memory_usage_percent": 100 - sample["memory_available_percent"],
            "flash_available_bytes": sample["flash_available"],
            "wan_up": int(sample["wan_up"]), "vpn_up": int(sample["vpn_up"]),
        })
        for source, target in {
            "cpu_percent": "cpu_usage_percent", "temperature_c": "temperature_c",
            "wan_rx_bps": "wan_download_bps", "wan_tx_bps": "wan_upload_bps",
        }.items():
            if source in sample:
                values[target] = sample[source]
    if "vpn_ok" in state:
        values["collector_singapore_exit"] = int(state["vpn_ok"])
    return "".join(f'shuwrt_{key}{{instance="shuwrt"}} {value}\n' for key, value in values.items())


def save_state(path, state):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(state) + "\n")
    temporary.chmod(0o600)
    temporary.replace(path)


def run(config, test_notification=False):
    state_path = Path(config["stateFile"])
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    now = time.time()

    def send(title, message, priority):
        request(config["ntfyUrl"], message.encode(), {
            "Title": title, "Priority": priority, "Tags": "router",
        })

    if test_notification:
        send("shuwrt: monitoring test", "Router resource monitoring can publish to ntfy alerts.", "low")
        return
    sample = None
    try:
        sample = collect(Router(config), config, state.get("previous"), now)
    except (OSError, ValueError, KeyError, RpcError):
        logging.warning("Router health collection failed; no credential or response payload logged")
    if sample is not None and not sample["verify_collector_exit"]:
        state.pop("vpn_ok", None)
        state.pop("vpn_checked_at", None)
    if sample is not None and sample["verify_collector_exit"]:
        if now - state.get("vpn_checked_at", 0) >= 300 or not sample["vpn_up"] or not state.get("vpn_ok", False):
            try:
                exit_info = json.loads(request("https://am.i.mullvad.net/json"))
                state["vpn_ok"] = bool(exit_info.get("mullvad_exit_ip") and
                                       exit_info.get("country") == config["expectedVpnCountry"])
            except (OSError, ValueError):
                state["vpn_ok"] = False
            state["vpn_checked_at"] = now
    if sample:
        previous = state.get("previous")
        if previous and previous["boot_id"] != sample["boot_id"]:
            state.setdefault("events", []).append("Router reboot detected; uptime is now "
                                                   f"{sample['uptime']} seconds.")
        state["previous"] = sample
    try:
        evaluate(sample, state, config, send, now)
        while state.get("events"):
            send("shuwrt: reboot detected", state["events"][0], "high")
            state["events"].pop(0)
    except OSError:
        logging.warning("ntfy delivery failed; alert transitions will retry next minute")
    try:
        request(config["metricsUrl"], metrics(sample, state, now).encode(),
                {"Content-Type": "text/plain"})
    except OSError:
        logging.warning("VictoriaMetrics delivery failed")
    save_state(state_path, state)
    print("Router health collected" if sample else "Router health unavailable")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--test-notification", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    run(json.loads(args.config.read_text()), args.test_notification)


if __name__ == "__main__":
    main()
