{pkgs}:
pkgs.runCommand "shuwrt-monitor-tests" {
  nativeBuildInputs = [pkgs.python3];
  src = ../.;
} ''
  export PYTHONDONTWRITEBYTECODE=1
  python -m unittest discover -s "$src/tests" -p 'test_*.py' -v
  touch "$out"
''
