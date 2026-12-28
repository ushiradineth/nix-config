inputs: _final: prev: {
  herdr-core = inputs.llm-agents.packages.${prev.stdenv.hostPlatform.system}.herdr-core;
}
