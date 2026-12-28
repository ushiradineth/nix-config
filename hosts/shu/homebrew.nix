{
  managedInstallsEnabled ? false,
  myvars,
  ...
}: {
  nix-homebrew = {
    enable = managedInstallsEnabled;
    user = myvars.username;
    enableRosetta = true;

    # Automatically migrate existing Homebrew installations
    autoMigrate = true;

    trust = {
      casks = [
        "nikitabobko/tap/aerospace"
        "raphaelsalaja/pond/pond"
        "libracoder/kiri/kiri"
      ];
      taps = [
        "tw93/tap"
        "nikitabobko/tap"
        "HaseebKhalid1507/tap"
      ];
      # commands = ["user/repo/command"];
      # formulae = ["user/repo/formula"];
    };
  };

  homebrew = {
    # Keep disabled by default for faster rebuilds. Enable with --with-installs.
    enable = managedInstallsEnabled;
    brews = [
      "defaultbrowser"
      "mole" # MacOS clean up utility
      "handbrake"
      "nvm"
      "czkawka"
    ];
    # Bundle cleanup replaces the trust store with the Brewfile's trusted entries.
    taps =
      [
        "homebrew/services"
        {
          name = "raphaelsalaja/pond";
          clone_target = "https://github.com/raphaelsalaja/pond";
        }
      ]
      ++ map (name: {
        inherit name;
        trusted = true;
      }) [
        "nikitabobko/tap"
        "tw93/tap"
        "HaseebKhalid1507/tap"
      ];
    casks = [
      "obs"
      "iina"
      "figma"
      "aerospace" # Tiling window manager
      "oversight" # Notify when camera or microphone gets active
      "bitwarden"
      "balenaetcher" # Burn OS images to USBs
      "burp-suite" # Web testing tool
      "ghostty" # Terminal emulator
      "whatsapp"
      "google-chrome"
      "google-drive"
      "discord"
      "medibangpaintpro"
      "notion-calendar"
      "obsidian"
      "tailscale-app"
      "drawpen" # For presentations (sketching on the screen)
      "utm" # Virtual Machines
      "affinity" # Photo editing
      "seafile-client"
      "insomnia"
      "helium-browser"
      "cloudflare-warp"
      "spotify"
      "modrinth" # Minecraft Launcher
      "osu"
      "handy" # Speech to text application
      "blankie" # Background noise
      "dbx" # DB client
      "raphaelsalaja/pond/pond" # Social bookmarks
      "tinycast" # Enhanced Spotlight
      "vorssaint" # Keep display alive when lid is closed
      "libracoder/kiri/kiri" # Docker replacement
      "herdr-app"
      "gwscli" # Google Workspace CLI for agents
    ];
    masApps = {
      "DaVinci Resolve" = 571213070;
      "Xcode" = 497799835;
    };

    onActivation = {
      autoUpdate = false; # Fetch the newest stable branch of Homebrew's git repo
      upgrade = true; # Upgrade outdated casks, formulae, and App Store apps
      # 'zap': uninstalls all formulae(and related files) not listed in the generated Brewfile
      cleanup = "zap";
    };
  };
}
