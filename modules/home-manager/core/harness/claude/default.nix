{
  config,
  lib,
  llm-agents,
  pkgs,
  ...
}: {
  programs.claude-code = {
    enable = true;
    package = llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.claude-code;
    settings.statusLine = {
      type = "command";
      command = "${lib.escapeShellArg "${config.home.profileDirectory}/bin/ai-quota"} claude-statusline";
    };
  };

  # Homebrew can put an older Claude CLI ahead of the managed profile on PATH.
  programs.zsh.shellAliases.claude = lib.getExe config.programs.claude-code.finalPackage;
}
