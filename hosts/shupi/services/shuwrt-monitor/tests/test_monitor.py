import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("monitor", Path(__file__).parents[1] / "monitor.py")
monitor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(monitor)


class Counters(unittest.TestCase):
    def test_cpu_excludes_double_counted_guest_and_counts_cores(self):
        total, idle, cpus = monitor.cpu_counters(
            "cpu  10 0 20 60 5 1 2 2 8 0\ncpu0 0\ncpu1 0\n"
        )
        self.assertEqual((total, idle, cpus), (100, 65, 2))

    def test_invalid_cpu_data(self):
        for text in ("", "cpu0 1 2", "cpu  1 2"):
            with self.assertRaises(ValueError):
                monitor.cpu_counters(text)

    def test_rates_and_counter_reset(self):
        previous = dict(boot_id="a", observed_at=100, cpu_total=100, cpu_idle=60,
                        wan_rx_bytes=1000, wan_tx_bytes=1000)
        current = dict(boot_id="a", observed_at=160, cpu_total=200, cpu_idle=140,
                       wan_rx_bytes=601000, wan_tx_bytes=500)
        result = monitor.derive(current, previous)
        self.assertAlmostEqual(result["cpu_percent"], 20)
        self.assertEqual(result["wan_rx_bps"], 80000)
        self.assertNotIn("wan_tx_bps", result)

    def test_boot_change_or_stale_samples_do_not_create_rates(self):
        previous = dict(boot_id="a", observed_at=0)
        for current in (dict(boot_id="b", observed_at=60),
                        dict(boot_id="a", observed_at=600)):
            self.assertEqual(monitor.derive(current.copy(), previous), current)


class AlertTransitions(unittest.TestCase):
    def setUp(self):
        self.state = {}
        self.sent = []

    def check(self, now, bad, send=None):
        alerts = monitor.Alerts(self.state, send or (lambda *args: self.sent.append(args)), now)
        alerts.check("CPU", bad, "CPU load", hold=300, recover=120)

    def test_spike_does_not_alert(self):
        self.check(0, True)
        self.check(60, False)
        self.check(360, False)
        self.assertEqual(self.sent, [])

    def test_sustained_alert_cooldown_and_recovery(self):
        self.check(0, True)
        self.check(300, True)
        self.check(360, True)
        self.assertEqual(len(self.sent), 1)
        self.check(400, False)
        self.check(519, False)
        self.assertEqual(len(self.sent), 1)
        self.check(520, False)
        self.assertEqual(len(self.sent), 2)
        self.assertIn("recovered", self.sent[-1][0])

    def test_unknown_cannot_count_as_recovery_or_sustained_load(self):
        self.check(0, True)
        self.check(299, None)
        self.check(300, True)
        self.assertEqual(self.sent, [])
        self.check(600, True)
        self.check(900, None)
        self.assertTrue(self.state["CPU"]["active"])

    def test_failed_delivery_is_retried(self):
        self.check(0, True)

        def fail(*_):
            raise OSError("ntfy unavailable")

        with self.assertRaises(OSError):
            self.check(300, True, send=fail)
        self.assertFalse(self.state["CPU"]["active"])
        self.check(360, True)
        self.assertEqual(len(self.sent), 1)

    def test_persistent_problem_reminds_only_after_six_hours(self):
        self.check(0, True)
        self.check(300, True)
        self.check(21899, True)
        self.assertEqual(len(self.sent), 1)
        self.check(21900, True)
        self.assertEqual(len(self.sent), 2)


class Output(unittest.TestCase):
    def test_vpn_membership_is_read_from_live_managed_policies(self):
        policies = {
            "example": {"interface": "wgmullvad", "src_addr": "aa:bb:cc:dd:ee:ff"},
            "shuwrt_phone": {"interface": "wgmullvad", "src_addr": "00:11:22:33:44:55"},
        }
        self.assertEqual(monitor.vpn_policy(policies, "aa:bb:cc:dd:ee:ff"), (True, False))
        policies["shuwrt_shupi"] = {"interface": "wgmullvad", "src_addr": "AA:BB:CC:DD:EE:FF", "enabled": "0"}
        self.assertEqual(monitor.vpn_policy(policies, "aa:bb:cc:dd:ee:ff"), (True, True))
        self.assertEqual(monitor.vpn_policy({}, "aa:bb:cc:dd:ee:ff"), (False, False))

    def test_unavailable_does_not_publish_stale_resource_values(self):
        output = monitor.metrics(None, {}, 123)
        self.assertIn('shuwrt_up{instance="shuwrt"} 0', output)
        self.assertNotIn("cpu_usage", output)

    def test_state_is_private_and_atomically_replaced(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.json"
            monitor.save_state(path, {"previous": {"boot_id": "a"}})
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertFalse(path.with_suffix(".tmp").exists())


if __name__ == "__main__":
    unittest.main()
