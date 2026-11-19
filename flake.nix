{
  description = "Finance Tracker rough-idea bootstrap and development tools";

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

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShellNoCC {
          packages = [
            pkgs.nodejs
            pkgs.bun
            pkgs.python3
            pkgs.uv
          ];
        };
      });
    };
}
