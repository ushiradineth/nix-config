let
  base = builtins.fromJSON (builtins.readFile ./config/opencode.json);
  policy = builtins.fromJSON (builtins.readFile ../../shared/policy.json);
in
  base // policy // {agents = base.agents // policy.agents;}
