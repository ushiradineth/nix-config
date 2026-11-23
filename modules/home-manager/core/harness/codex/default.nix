{
  config,
  llm-agents,
  pkgs,
  ...
}: let
  shared = ../../shared;
  inherit (pkgs) lib;
  toml = pkgs.formats.toml {};
  codex = llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.codex;
  launcher = pkgs.writeShellApplication {
    name = "codex";
    text = ''
      daemon_args=(--no-daemon)
      use_jiyu_profile() {
        local arg
        for arg in "$@"; do
          case "$arg" in
            --) break ;;
            -p*|--profile|--profile=*) return 1 ;;
            --remote|--remote=*) return 1 ;;
            --no-daemon) daemon_args=() ;;
          esac
        done

        while (( $# > 0 )); do
          case "$1" in
            -c|--config|-C|--cd|-m|--model|-s|--sandbox|-a|--ask-for-approval|-i|--image|--add-dir|--enable|--disable|--local-provider)
              (( $# >= 2 )) || return 1
              shift 2 ;;
            -c?*|-C?*|-m?*|-s?*|-a?*|-i?*|--config=*|--cd=*|--model=*|--sandbox=*|--ask-for-approval=*|--image=*|--add-dir=*|--enable=*|--disable=*|--local-provider=*|--strict-config|--oss|--approve-for-me|--search|--no-alt-screen|--no-daemon|--worktree)
              shift ;;
            --|resume|fork) return 0 ;;
            debug) [[ "''${2:-}" == prompt-input ]]; return ;;
            # Administrative and non-interactive commands keep native config selection.
            agents|exec|e|review|login|logout|mcp|plugin|app-server|remote-control|app|completion|update|doctor|sandbox|apply|a|queue|archive|delete|migrate-rollouts|unarchive|cloud|exec-server|features|help|-*)
              return 1 ;;
            *) return 0 ;;
          esac
        done
        return 0
      }

      if [[ -t 0 && -t 1 ]]; then
        export JIYU_CODEX_ATTENTION_PID="$$"
      fi
      if use_jiyu_profile "$@"; then
        set -- --profile jiyu "''${daemon_args[@]}" "$@"
      fi
      exec ${lib.getExe codex} "$@"
    '';
  };
  hook = pkgs.writeShellApplication {
    name = "codex-jiyu-hook";
    runtimeInputs = [pkgs.jq pkgs.wakatime-cli];
    text = builtins.readFile ./hook.sh;
  };
  hookCommand = action: timeout: extra:
    {
      type = "command";
      command = "${hook}/bin/codex-jiyu-hook ${action}";
      inherit timeout;
    }
    // extra;
  attention = action: hookCommand "attention ${action}" 2 {};
  wakapi = hookCommand "wakapi" 10 {async = true;};
  questionHook = action: {
    matcher = "^request_user_input$";
    hooks = [(attention action)];
  };
  roles = {
    general = {
      description = "Bounded implementation with explicit file ownership; no delegation.";
      developer_instructions = builtins.readFile (shared + /prompts/worker.md);
    };
    explore = {
      description = "Read-only source mapping and evidence gathering; no delegation.";
      features.shell_tool = false;
      developer_instructions = ''
        Trace the assigned behavior in source. Return file locations, evidence and open questions.
        Stay read-only and do not launch agents or request expanded sandbox permissions.
      '';
    };
    reviewer = {
      description = "Read-only correctness, comment and maintainability review; no delegation.";
      features.shell_tool = false;
      developer_instructions = builtins.readFile (shared + /prompts/reviewer.md) + "\nDo not request expanded sandbox permissions.\n";
    };
  };
  guidance = lib.concatStringsSep "\n\n" (map builtins.readFile [
    (shared + /AGENTS.md)
    (shared + /instructions/shell.md)
    (shared + /prompts/jiyu.md)
    ./instructions.md
  ]);
  skills = lib.filterAttrs (name: type: type == "directory" && builtins.pathExists (shared + "/skills/${name}/SKILL.md")) (builtins.readDir (shared + /skills));
  profile = toml.generate "codex-jiyu.config.toml" {
    developer_instructions = guidance;
    agents.max_depth = 1;
    features.multi_agent = true;
    features.code_mode = true;
    suppress_unstable_features_warning = true;
    hooks = {
      UserPromptSubmit = [{hooks = [(attention "start") wakapi];}];
      Stop = [{hooks = [(attention "complete") wakapi];}];
      PreToolUse = [(questionHook "question")];
      PostToolUse = [(questionHook "resolved")];
      Interrupt = [{hooks = [(attention "resolved")];}];
      SessionEnd = [{hooks = [(attention "resolved")];}];
    };
  };
  python = pkgs.python3.withPackages (ps: [ps.tomlkit]);
  applyProfile = pkgs.writeShellScript "codex-apply-jiyu-profile" ''
    exec ${lib.getExe python} ${./apply-profile.py} ${profile} "$1"
  '';
in {
  home.packages = [launcher];
  home.activation.codexJiyuProfile = config.lib.dag.entryAfter ["linkGeneration"] ''
    run ${applyProfile} "$HOME/.codex/jiyu.config.toml"
  '';
  home.file =
    lib.mapAttrs' (name: role:
      lib.nameValuePair ".codex/agents/jiyu-${name}.toml" {
        source = toml.generate "codex-jiyu-${name}.toml" (role // {name = "jiyu-${name}";});
      })
    roles
    // lib.mapAttrs' (name: _:
      lib.nameValuePair ".agents/skills/${name}" {
        source = "${shared}/skills/${name}";
      })
    skills;
}
