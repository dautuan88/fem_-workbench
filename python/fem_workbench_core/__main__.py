"""Allow running `python -m fem_workbench_core`."""

from .cli import main

if __name__ == "__main__":
    raise SystemExit(main())
