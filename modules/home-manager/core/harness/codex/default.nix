{
  llm-agents,
  pkgs,
  ...
}: let
  shared = ../../shared;
  inherit (pkgs) lib;
  toml = pkgs.formats.toml {};
  roles = {
    general = {
      description = "Bounded implementation with explicit file ownership; no delegation.";
      developer_instructions = builtins.readFile (shared + /prompts/worker.md);
    };
    explore = {
      description = "Read-only source mapping and evidence gathering; no delegation.";
      sandbox_mode = "read-only";
      developer_instructions = ''
        Trace the assigned behavior in source. Return file locations, evidence and open questions.
        Stay read-only and do not launch agents or request expanded sandbox permissions.
      '';
    };
    reviewer = {
      description = "Read-only correctness, comment and maintainability review; no delegation.";
      sandbox_mode = "read-only";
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
in {
  home.packages = [llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.codex];
  home.file =
    {
      ".codex/jiyu.config.toml".source = toml.generate "codex-jiyu.config.toml" {
        developer_instructions = guidance;
        agents.max_depth = 1;
        features.multi_agent = true;
      };
    }
    // lib.mapAttrs' (name: role:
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
