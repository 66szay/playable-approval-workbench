"""Start the local Cocos project tools, including under embedded Python."""
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from playable.__main__ import main
    raise SystemExit(main())
