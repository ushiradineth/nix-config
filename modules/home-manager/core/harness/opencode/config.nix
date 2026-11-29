let
  base = builtins.fromJSON (builtins.readFile ./config/opencode.json);
  policy = builtins.fromJSON (builtins.readFile ../../shared/policy.json);
  models = builtins.fromJSON (builtins.readFile ../../shared/models.json);
  coding = builtins.head models.coding;
  quick = builtins.head models.explore;
  onDemandServers = ["actualbudget" "documents" "google"];
in
  base
  // policy
  // {
    model = coding;
    mcp =
      policy.mcp
      // {
        servers =
          builtins.mapAttrs (
            name: server:
              if builtins.elem name onDemandServers
              then server // {disabled = true;}
              else server
          )
          policy.mcp.servers;
      };
    agents =
      base.agents
      // policy.agents
      // {
        general = policy.agents.general // {model = coding;};
        explore = policy.agents.explore // {model = quick;};
        reviewer = policy.agents.reviewer // {model = builtins.head models.escalation;};
        commit-message = {
          mode = "primary";
          description = "Draft a one-line commit subject from the supplied diff.";
          model = quick;
          permissions = [
            {
              action = "*";
              resource = "*";
              effect = "deny";
            }
          ];
        };
        title = {model = quick;};
      };
  }
