{
  description = "Finance Tracker development environment and documentation package";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { nixpkgs, ... }:
    let
      forAllSystems = f:
        nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ]
          (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs: {
        default = pkgs.runCommandNoCC "finance-tracker-bootstrap" {
          meta = {
            description = "Finance Tracker README and license";
            license = pkgs.lib.licenses.unlicense;
          };
        } ''
          install -Dm644 ${./README.md} "$out/share/finance-tracker/README.md"
          install -Dm644 ${./UNLICENSE} "$out/share/finance-tracker/UNLICENSE"
        '';
      });

      devShells = forAllSystems (pkgs:
        let
          coreutils = "${pkgs.coreutils}/bin";
          projectRoot = ''
            finance_tracker_project_root() {
              local physical git_top
              physical=$(pwd -P 2>/dev/null) || return 1
              [[ -n $physical ]] || return 1
              git_top=$(unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR && git rev-parse --show-toplevel 2>/dev/null) || return 1
              [[ -n $git_top ]] || return 1
              git_top=$(${coreutils}/realpath -e -- "$git_top" 2>/dev/null) || return 1
              [[ $physical == "$git_top" && -f flake.nix ]] || return 1
              ${coreutils}/sha256sum --check --status 2>/dev/null <<< '${builtins.hashFile "sha256" ./flake.nix}  flake.nix' || return 1
              printf '%s\n' "$physical"
            }
          '';
          nixWrapper = pkgs.writeShellScriptBin "nix" ''
            set -eu
            ${projectRoot}

            self=$(${coreutils}/realpath -e -- "$0")
            host_nix=
            while IFS= read -r candidate; do
              if resolved=$(${coreutils}/realpath -e -- "$candidate") && [[ $resolved != "$self" ]]; then
                host_nix=$candidate
                break
              fi
            done < <(type -aP nix)

            if [[ -z $host_nix ]]; then
              printf 'nix wrapper: no other nix executable found on PATH\n' >&2
              exit 127
            fi

            if [[ $# != 1 || $1 != build || -z ''${FINANCE_TRACKER_PROJECT_ROOT:-} ]] ||
               ! root=$(finance_tracker_project_root) || [[ $root != "$FINANCE_TRACKER_PROJECT_ROOT" ]]; then
              exec "$host_nix" "$@"
            fi

            errors=$(${coreutils}/mktemp)
            trap '${coreutils}/rm -f -- "$errors"' EXIT
            out=$("$host_nix" build --no-link --print-out-paths 2>"$errors") || {
              status=$?
              ${coreutils}/cat -- "$errors" >&2 || :
              exit "$status"
            }
            if [[ $out != /* || $out == *$'\n'* || ! -d $out ]]; then
              printf 'nix wrapper: expected exactly one directory output from nix build\n' >&2
              exit 1
            fi

            if [[ -L ./result || -d ./result ]]; then
              ${coreutils}/rm -rf -- ./result
            elif [[ -e ./result ]]; then
              printf 'nix wrapper: ./result is not a symlink or directory\n' >&2
              exit 1
            fi
            ${coreutils}/cp -rL --no-preserve=mode,ownership -- "$out" ./result
            ${coreutils}/chmod -R u+rwX -- ./result
          '';
        in
        {
          default = pkgs.mkShellNoCC {
            packages = [
              nixWrapper
              pkgs.nodejs
              pkgs.bun
              pkgs.python3
              pkgs.uv
            ];
            shellHook = ''
              unset FINANCE_TRACKER_PROJECT_ROOT
              if FINANCE_TRACKER_PROJECT_ROOT=$(
                ${projectRoot}
                finance_tracker_project_root
              ); then
                export FINANCE_TRACKER_PROJECT_ROOT
              else
                unset FINANCE_TRACKER_PROJECT_ROOT
              fi
            '';
          };
        });
    };
}
