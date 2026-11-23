{
  lib,
  pkgs,
}: let
  root = ../modules/home-manager/core/shared;
  config = import ../modules/home-manager/core/harness/opencode/config.nix;
  models = builtins.fromJSON (builtins.readFile (root + /models.json));
  skills = builtins.readDir (root + /skills);
  names = builtins.attrNames skills;
  agents = lib.filterAttrs (_: agent: !(agent.disabled or false)) config.agents;
  primaries = lib.filterAttrs (_: agent: builtins.elem (agent.mode or "subagent") ["primary" "all"]) agents;
  promptExists = agent:
    if !(agent ? system)
    then true
    else let
      match = builtins.match "\\{file:\\./(.*)\\}" agent.system;
    in
      match != null && builtins.pathExists (root + "/${builtins.head match}");
  commands = builtins.readDir (root + /commands);
  commandValid = name: let
    content = builtins.readFile (root + "/commands/${name}");
    parts = lib.splitString "---\n" content;
    target =
      if name == "assistant.md"
      then "assistant"
      else "jiyu";
  in
    lib.hasSuffix ".md" name
    && builtins.length parts >= 3
    && lib.hasInfix "\nagent: ${target}\n" ("\n" + builtins.elemAt parts 1);
  identityValid = name: let
    path = root + "/skills/${name}/SKILL.md";
    content = builtins.readFile path;
    parts = lib.splitString "---\n" content;
    frontmatter = builtins.elemAt parts 1;
  in
    lib.hasPrefix "---\n" content
    && lib.hasInfix "\nname: ${name}\n" ("\n" + frontmatter)
    && lib.hasInfix "description:" frontmatter;
  tests = {
    primary-registration = builtins.attrNames primaries == ["assistant" "commit-message" "jiyu" "sudo-jiyu"] && config.default_agent == "jiyu";
    leaf-registration = lib.all (name: builtins.hasAttr name agents) ["general" "explore" "reviewer"];
    role-models =
      config.model
      == builtins.head models.coding
      && agents.general.model == config.model
      && agents.reviewer.model == builtins.head models.escalation
      && agents.explore.model == builtins.head models.explore
      && agents.title.model == agents.explore.model
      && agents.commit-message.model == agents.explore.model;
    prompt-references = lib.all promptExists (builtins.attrValues agents);
    command-targets = lib.all commandValid (builtins.attrNames commands);
    discoverable-identities = lib.all identityValid names;
    upstream-attribution = lib.all (name: builtins.pathExists (root + "/skills/${name}/LICENSE")) [
      "jiyu-mode"
      "interrogate"
      "show-me-your-work"
      "loop-on-ci"
      "fix-merge-conflicts"
      "thermo-nuclear-code-quality-review"
      "prune-tests"
      "untangle-codebase"
    ];
  };
  failures = builtins.attrNames (lib.filterAttrs (_: passed: !passed) tests);
in
  assert lib.assertMsg (failures == []) "Agent harness configuration failed: ${lib.concatStringsSep ", " failures}";
    pkgs.runCommand "agent-guidance-tests" {
      nativeBuildInputs = [pkgs.bash pkgs.coreutils pkgs.diffutils pkgs.shellcheck];
    } ''
      bash -n ${root}/skills/show-me-your-work/scripts/log.sh
      shellcheck ${root}/skills/show-me-your-work/scripts/log.sh
      bash ${./jiyu-log.sh} ${root}/skills/show-me-your-work/scripts/log.sh
      touch "$out"
    ''
