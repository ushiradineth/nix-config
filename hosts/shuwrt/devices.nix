{myvars}: {
  # Use the fixed per-network Wi-Fi MAC for wireless devices.
  # mullvad = true generates routing, DNS and a fail-closed firewall guard together.
  shupi = {
    ip = myvars.hostLocalAddresses.shupi;
    mac = "2C:CF:67:B7:51:92";
    mullvad = true;
  };
  shu = {
    ip = myvars.hostLocalAddresses.shu;
    mac = "0A:66:50:5A:31:ED";
    mullvad = false;
  };
  s25 = {
    ip = myvars.hostLocalAddresses.s25;
    mac = "B2:ED:8C:7A:73:69";
    mullvad = false;
  };
  shuwin = {
    ip = myvars.hostLocalAddresses.shuwin;
    mac = "9C:6B:00:51:DA:00";
    mullvad = false;
  };
}
