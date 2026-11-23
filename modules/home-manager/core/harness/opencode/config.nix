let
  base = builtins.fromJSON (builtins.readFile ./config/opencode.json);
  policy = builtins.fromJSON (builtins.readFile ../../shared/policy.json);
  models = builtins.fromJSON (builtins.readFile ../../shared/models.json);
  coding = builtins.head models.coding;
  quick = builtins.head models.explore;
in
  base
  // policy
  // {
    model = coding;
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
