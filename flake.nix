{
  description = "Fylgja development environment and documentation package";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { nixpkgs, ... }:
    let
      forAllSystems = f:
        nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ]
          (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs:
        let
          guides = builtins.path {
            name = "fylgja-guides";
            path = ./docs;
            filter = path: type: type == "regular" && pkgs.lib.hasSuffix ".md" path;
          };
        in
        {
          default = pkgs.runCommandNoCC "fylgja-bootstrap" {
            meta = {
              description = "Fylgja README with its logo, guides, screenshots and license";
              license = pkgs.lib.licenses.agpl3Plus;
            };
          } ''
            install -Dm644 ${./README.md} "$out/share/fylgja/README.md"
            install -Dm644 ${./LICENSE} "$out/share/fylgja/LICENSE"
            install -Dm644 -t "$out/share/fylgja/docs" ${guides}/*.md
            install -Dm644 ${./docs/logo/fylgja-icon-light.svg} "$out/share/fylgja/docs/logo/fylgja-icon-light.svg"
            install -Dm644 ${./docs/logo/fylgja-icon-dark.svg} "$out/share/fylgja/docs/logo/fylgja-icon-dark.svg"
            install -Dm644 -t "$out/share/fylgja/docs/screenshots" ${./docs/screenshots}/*
          '';
        });

      devShells = forAllSystems (pkgs:
        let
          coreutils = "${pkgs.coreutils}/bin";
          checkoutIdentity = ''
            fylgja_checkout_identity() {
              local cwd_id git_top git_id
              pwd -P >/dev/null 2>&1 || return 1
              cwd_id=$(${coreutils}/stat -Lc '%d:%i' -- . 2>/dev/null) || return 1
              git_top=$(
                unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR &&
                git rev-parse --show-toplevel 2>/dev/null && printf '.'
              ) || return 1
              [[ $git_top == *$'\n.' ]] || return 1
              git_top=''${git_top%$'\n.'}
              [[ $git_top == /* ]] || return 1
              git_id=$(${coreutils}/stat -Lc '%d:%i' -- "$git_top" 2>/dev/null) || return 1
              [[ -n $cwd_id && $cwd_id == "$git_id" && -f flake.nix ]] || return 1
              ${coreutils}/sha256sum --check --status 2>/dev/null <<< '${builtins.hashFile "sha256" ./flake.nix}  flake.nix' || return 1
              printf '%s\n' "$cwd_id"
            }
          '';
          nixWrapper = pkgs.writeShellScriptBin "nix" ''
            set -eu
            ${checkoutIdentity}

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

            if [[ $# != 1 || $1 != build || -z ''${FYLGJA_CHECKOUT_ID:-} ]] ||
               ! checkout_id=$(fylgja_checkout_identity) || [[ $checkout_id != "$FYLGJA_CHECKOUT_ID" ]]; then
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
          pinnedBiome = (builtins.fromJSON (builtins.readFile ./backend/package.json)).devDependencies."@biomejs/biome";
          biome = pkgs.writeShellScriptBin "fylgja-biome" (
            if pkgs.biome.version == pinnedBiome then
              ''exec ${pkgs.biome}/bin/biome "$@"''
            else
              ''
                printf 'biome: the dev shell provides %s, but backend/package.json pins %s\n' '${pkgs.biome.version}' '${pinnedBiome}' >&2
                exit 1
              ''
          );
          # PyPI's packages need the C++ library, which only this one program gets: in the whole shell it would break the host's nix.
          mlPython = pkgs.writeShellScript "fylgja-ml-python" ''
            folder=$PWD
            until [[ -z $folder || -f $folder/ml/pyproject.toml ]]; do
              folder=''${folder%/*}
            done
            # Only the checkout of the working directory counts: a worktree inside another checkout must not run that one's code.
            if [[ ! -x $folder/ml/.venv/bin/python ]]; then
              printf 'ML_PYTHON: no ml/.venv in this checkout; run uv sync --locked in ml/\n' >&2
              exit 127
            fi
            export LD_LIBRARY_PATH=${pkgs.stdenv.cc.cc.lib}/lib''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
            exec "$folder/ml/.venv/bin/python" "$@"
          '';
          pinnedPlaywright = (builtins.fromJSON (builtins.readFile ./frontend/package.json)).devDependencies."@playwright/test";
          playwrightFonts = pkgs.makeFontsConf { fontDirectories = [ pkgs.dejavu_fonts ]; };
          playwright =
            if pkgs.playwright-driver.version == pinnedPlaywright then
              {
                PLAYWRIGHT_BROWSERS_PATH = pkgs.playwright-driver.browsers.override {
                  withFirefox = false;
                  withWebkit = false;
                };
                PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
                FYLGJA_PLAYWRIGHT_FONTCONFIG = playwrightFonts;
              }
            else
              {
                FYLGJA_PLAYWRIGHT_MISMATCH = "dev shell provides ${pkgs.playwright-driver.version}, frontend pins ${pinnedPlaywright}";
              };
        in
        {
          default = pkgs.mkShellNoCC ({
            packages = [
              nixWrapper
              pkgs.nodejs
              pkgs.bun
              pkgs.curl
              pkgs.postgresql_18
              pkgs.python313
              pkgs.ruff
              pkgs.uv
            ];
            BIOME_BINARY = "${biome}/bin/fylgja-biome";
            ML_PYTHON = "${mlPython}";
            UV_PYTHON = "${pkgs.python313}/bin/python3.13";
            UV_PYTHON_DOWNLOADS = "never";
            shellHook = ''
              unset FYLGJA_CHECKOUT_ID
              if FYLGJA_CHECKOUT_ID=$(
                ${checkoutIdentity}
                fylgja_checkout_identity
              ); then
                export FYLGJA_CHECKOUT_ID
              else
                unset FYLGJA_CHECKOUT_ID
              fi
            '';
          } // playwright);
        });
    };
}
