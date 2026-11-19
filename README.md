# Finance Tracker

## Summary

A personal financial planner concept for ING Deutschland accounts, with possible ML features. This repository is at the rough-idea stage. There is no design draft or runnable application.

## Installation

With Nix flakes enabled, enter the development environment from the repository root:

```sh
nix develop
```

The shell provides Node.js and Bun for TypeScript, and Python and uv for ML development.

## Usage

There is no application to start yet. The default Nix package contains this README and the license. The first milestone is to verify unattended, read-only transaction sync with ING.

## Architecture

The mobile-first Next.js frontend will use Tailwind CSS and shadcn/ui and call the TypeScript backend. The backend will read from ING through `lib-fints` and store financial data in PostgreSQL using Drizzle ORM. Python is reserved for a separate ML component later.

## License

[Unlicense](UNLICENSE). Third-party dependencies retain their own licenses.
