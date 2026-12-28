# macOS development bootstrap

Use OrbStack for general isolated Docker development on macOS. For the dedicated
[Mac gate host](MAC_GATE_HOST.md), use its Lima VM. The Linux gate remains
authoritative. PostgreSQL runs in the isolated Compose project. See the
[scope decision](../adr/ADR-094-native-macos-development-runtime.md).

From a task worktree, run:

```bash
scripts/dev/mac-bootstrap.sh
```

The check runs with the macOS system Bash. It reports missing or mismatched
requirements and exits nonzero. It warns if OrbStack reports less than 10 GiB
of Docker memory. To inspect the fleet aliases from your private SSH config,
repeat `--ssh-alias HOST` for each alias. The check evaluates local OpenSSH
configuration without connecting. OpenSSH can fall back to a literal hostname,
so successful evaluation does not confirm an alias is defined or reachable.

To install the Homebrew packages explicitly, first set up [Homebrew](https://brew.sh/)
and follow its shell setup instructions. Then run:

```bash
scripts/dev/mac-bootstrap.sh --install
```

This runs `brew bundle --no-upgrade` with the repository Brewfile. Add the
Homebrew tools to the current shell's PATH and open OrbStack before rerunning
the check:

```bash
export PATH="$(brew --prefix coreutils)/libexec/gnubin:$(brew --prefix findutils)/libexec/gnubin:$(brew --prefix util-linux)/bin:$(brew --prefix python@3.13)/libexec/bin:$(brew --prefix)/bin:$PATH"
docker context use orbstack
```

The bootstrap check only reports Node and pnpm version mismatches and prints
remediation commands. Even with `--install`, it does not install or load nvm,
Node, or pnpm. Install them from the repository root after setting up the
Homebrew PATH. These steps run without sudo.

```bash
brew install nvm
mkdir -p "$HOME/.nvm"
export NVM_DIR="$HOME/.nvm"
. "$(brew --prefix nvm)/nvm.sh" --no-use
nvm install "$(cat .node-version)"
nvm use "$(cat .node-version)"
npm install --global "$(node -p 'require("./package.json").packageManager')"
```

`.node-version` pins Node to match the Dockerfile, and `packageManager` in
`package.json` pins pnpm. To load nvm and select Node in new terminals, add
these lines to your shell profile after the Homebrew PATH setup. Replace
`24.22.2` with the exact version from `.node-version` if the pin changes.

```bash
export NVM_DIR="$HOME/.nvm"
. "$(brew --prefix nvm)/nvm.sh" --no-use
nvm use --silent 24.22.2
```

Rerun `scripts/dev/mac-bootstrap.sh` to verify both versions. The Brewfile
tracks the Homebrew formula choices, with Python on the `python@3.13` line.

Set `umask 022` before creating the task worktree so the container user can
read and execute checked-out scripts. If a worktree was created with a
restrictive mask, preserve its changes and recreate it under the corrected mask.
The isolated environment's macOS socket check uses the system `netstat`.
Continue with [isolated setup](ISOLATED_DEVELOPMENT_ENVIRONMENT.md#initialize-and-inspect).

Run the fake-tool smoke test with `bash scripts/dev/mac-bootstrap.test.sh`.
