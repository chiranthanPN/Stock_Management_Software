#!/usr/bin/env python3
"""
StockPilot unified launcher.

Starts PostgreSQL (Docker Compose), Python Scikit-learn ML service,
database migrations/seed, Node.js TypeScript API, and React Vite frontend.

Usage:
  python run.py              # Start full stack (auto-seeds on empty DB)
  python run.py --seed       # Force re-seed sample MSME data before starting
  python run.py --skip-db    # Use existing PostgreSQL via .env DATABASE_URL
  python run.py --open       # Open http://localhost:5173 in browser when ready
  python run.py --test       # Run ML, backend, and frontend test suites
"""

from __future__ import annotations

import argparse
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKEND_DIR = ROOT / "backend"
FRONTEND_DIR = ROOT / "frontend"
ML_DIR = ROOT / "ml-service"

IS_WINDOWS = os.name == "nt"
NPM_BIN = "npm.cmd" if IS_WINDOWS else "npm"
VENV_PYTHON = ML_DIR / ".venv" / ("Scripts/python.exe" if IS_WINDOWS else "bin/python")


def log(prefix: str, message: str) -> None:
    print(f"[{prefix}] {message}", flush=True)


def run_sync(cmd: list[str], cwd: Path = ROOT, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, cwd=cwd, check=check, text=True)


def stream_output(proc: subprocess.Popen[str], prefix: str) -> None:
    if proc.stdout is None:
        return
    for line in iter(proc.stdout.readline, ""):
        if line:
            print(f"[{prefix}] {line.rstrip()}", flush=True)


def start_service(cmd: list[str], cwd: Path, prefix: str) -> subprocess.Popen[str]:
    creationflags = subprocess.CREATE_NEW_PROCESS_GROUP if IS_WINDOWS else 0
    proc = subprocess.Popen(
        cmd,
        cwd=cwd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        creationflags=creationflags,
    )
    t = threading.Thread(target=stream_output, args=(proc, prefix), daemon=True)
    t.start()
    return proc


def stop_process_tree(proc: subprocess.Popen[str], name: str) -> None:
    if proc.poll() is not None:
        return
    log("runner", f"Stopping {name} (PID {proc.pid})...")
    try:
        if IS_WINDOWS:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
        else:
            proc.terminate()
            proc.wait(timeout=5)
    except Exception:
        proc.kill()


def wait_for_http(url: str, name: str, timeout_s: float = 45.0, proc: subprocess.Popen[str] | None = None) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if proc is not None and proc.poll() is not None:
            raise RuntimeError(f"{name} exited early with code {proc.returncode}")
        try:
            with urllib.request.urlopen(url, timeout=2) as res:
                if 200 <= res.status < 500:
                    log("runner", f"{name} is ready at {url}")
                    return
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            time.sleep(0.8)
    raise TimeoutError(f"Timed out waiting for {name} at {url}")


def wait_for_port(host: str, port: int, name: str, timeout_s: float = 45.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(1.5)
            if sock.connect_ex((host, port)) == 0:
                log("runner", f"{name} is accepting connections on {host}:{port}")
                return
        time.sleep(0.8)
    raise TimeoutError(f"Timed out waiting for {name} on {host}:{port}")


def ensure_env_file() -> None:
    env_file = ROOT / ".env"
    example_file = ROOT / ".env.example"
    if not env_file.exists() and example_file.exists():
        shutil.copyfile(example_file, env_file)
        log("runner", "Created .env from .env.example")


def ensure_dependencies() -> None:
    if not VENV_PYTHON.exists():
        log("runner", "Creating Python virtual environment for ml-service...")
        run_sync([sys.executable, "-m", "venv", str(ML_DIR / ".venv")])
        run_sync([str(VENV_PYTHON), "-m", "pip", "install", "-r", str(ML_DIR / "requirements.txt")])

    if not (BACKEND_DIR / "node_modules").exists():
        log("runner", "Installing backend Node.js dependencies...")
        run_sync([NPM_BIN, "--prefix", str(BACKEND_DIR), "install"])

    if not (FRONTEND_DIR / "node_modules").exists():
        log("runner", "Installing frontend Node.js dependencies...")
        run_sync([NPM_BIN, "--prefix", str(FRONTEND_DIR), "install"])


def is_docker_running() -> bool:
    res = subprocess.run(
        ["docker", "info"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return res.returncode == 0


def start_docker_desktop() -> None:
    log("runner", "Docker daemon is stopped. Starting Docker Desktop...")
    res = subprocess.run(
        ["docker", "desktop", "start"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if is_docker_running():
        log("runner", "Docker Desktop is ready")
        return

    if res.returncode != 0 or IS_WINDOWS:
        candidates: list[Path] = []
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            candidates.append(Path(local_app_data) / "Programs" / "DockerDesktop" / "Docker Desktop.exe")
        docker_bin = shutil.which("docker")
        if docker_bin:
            candidates.append(Path(docker_bin).resolve().parents[2] / "Docker Desktop.exe")
        candidates.append(Path(r"C:\Program Files\Docker\Docker\Docker Desktop.exe"))

        for exe in candidates:
            if exe.exists():
                subprocess.Popen([str(exe)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                break

    deadline = time.monotonic() + 120.0
    last_log = 0.0
    while time.monotonic() < deadline:
        if is_docker_running():
            log("runner", "Docker Desktop is ready")
            return
        now = time.monotonic()
        if now - last_log >= 10.0:
            log("runner", "Waiting for Docker Desktop engine...")
            last_log = now
        time.sleep(2.0)

    raise RuntimeError(
        "Docker daemon did not become ready in time. Please open Docker Desktop manually, or pass --skip-db to use an external PostgreSQL instance."
    )


def ensure_postgres_running() -> None:
    if shutil.which("docker") is None:
        raise RuntimeError(
            "Docker CLI not found. Install Docker Desktop or pass --skip-db to use an external PostgreSQL instance."
        )

    if not is_docker_running():
        start_docker_desktop()

    log("runner", "Starting PostgreSQL container via docker compose...")
    run_sync(["docker", "compose", "up", "-d", "postgres"], cwd=ROOT)
    wait_for_port("127.0.0.1", 5432, "PostgreSQL")

    # Wait until pg_isready succeeds inside container
    for _ in range(25):
        res = subprocess.run(
            ["docker", "compose", "exec", "-T", "postgres", "pg_isready", "-U", "stockpilot", "-d", "stockpilot"],
            cwd=ROOT,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        if res.returncode == 0:
            log("runner", "PostgreSQL is ready")
            return
        time.sleep(1.0)
    raise TimeoutError("PostgreSQL container started but pg_isready did not succeed in time.")


def is_database_empty() -> bool:
    check_js = (
        "import pg from 'pg'; "
        "const c = new pg.Client({ connectionString: process.env.DATABASE_URL || 'postgresql://stockpilot:stockpilot_dev_pass@localhost:5432/stockpilot' }); "
        "await c.connect(); "
        "const r = await c.query('SELECT COUNT(*)::int AS cnt FROM warehouses'); "
        "console.log(r.rows[0].cnt); "
        "await c.end();"
    )
    res = subprocess.run(
        ["node", "--input-type=module", "-e", check_js],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        check=False,
    )
    if res.returncode != 0:
        return True
    try:
        return int(res.stdout.strip().splitlines()[-1]) == 0
    except ValueError:
        return True


def run_all_tests() -> int:
    ensure_dependencies()
    log("test", "Running Python ML service tests (pytest)...")
    run_sync([str(VENV_PYTHON), "-m", "pytest", "-v"], cwd=ML_DIR)

    log("test", "Building & testing Node.js backend...")
    run_sync([NPM_BIN, "--prefix", str(BACKEND_DIR), "run", "build"])
    run_sync([NPM_BIN, "--prefix", str(BACKEND_DIR), "test"])

    log("test", "Building & testing React frontend...")
    run_sync([NPM_BIN, "--prefix", str(FRONTEND_DIR), "run", "build"])
    run_sync([NPM_BIN, "--prefix", str(FRONTEND_DIR), "test"])

    log("test", "All test suites passed!")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the complete StockPilot stack.")
    parser.add_argument("--seed", action="store_true", help="Force re-seed sample MSME data before starting.")
    parser.add_argument("--skip-db", action="store_true", help="Skip starting Docker PostgreSQL container.")
    parser.add_argument("--open", action="store_true", help="Open the frontend URL in your browser once ready.")
    parser.add_argument("--test", action="store_true", help="Run ML, backend, and frontend builds & tests and exit.")
    args = parser.parse_args()

    if args.test:
        return run_all_tests()

    processes: list[tuple[str, subprocess.Popen[str]]] = []

    def cleanup(*_args: object) -> None:
        log("runner", "Shutting down StockPilot services...")
        for name, proc in reversed(processes):
            stop_process_tree(proc, name)
        sys.exit(0)

    signal.signal(signal.SIGINT, cleanup)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, cleanup)

    try:
        ensure_env_file()
        ensure_dependencies()

        if not args.skip_db:
            ensure_postgres_running()
        # 1. Start Python ML service first so seed can generate Scikit-learn forecasts immediately.
        log("runner", "Starting Python Scikit-learn ML service on :8000...")
        ml_proc = start_service(
            [str(VENV_PYTHON), "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"],
            cwd=ML_DIR,
            prefix="ml",
        )
        processes.append(("ml-service", ml_proc))
        wait_for_http("http://127.0.0.1:8000/health", "ML Service", proc=ml_proc)

        # 2. Run PostgreSQL migrations & optionally seed sample data only when --seed is passed.
        log("runner", "Running PostgreSQL migrations...")
        run_sync([NPM_BIN, "--prefix", str(BACKEND_DIR), "run", "migrate"])

        if args.seed:
            log("runner", "Seeding sample MSME data and generating ML forecasts...")
            run_sync([NPM_BIN, "--prefix", str(BACKEND_DIR), "run", "seed"])
        elif is_database_empty():
            log("runner", "Database is empty — ready for your initial data upload at http://localhost:5173 (or pass --seed for sample data).")
        else:
            log("runner", "Using existing PostgreSQL data (pass --seed to reset with sample data).")

        # 3. Start Node.js API server.
        log("runner", "Starting Node.js TypeScript API on :4000...")
        api_proc = start_service([NPM_BIN, "--prefix", str(BACKEND_DIR), "run", "dev"], cwd=BACKEND_DIR, prefix="api")
        processes.append(("backend-api", api_proc))
        wait_for_http("http://127.0.0.1:4000/health", "Backend API", proc=api_proc)

        # 4. Start React Vite frontend.
        log("runner", "Starting React Vite frontend on :5173...")
        web_proc = start_service([NPM_BIN, "--prefix", str(FRONTEND_DIR), "run", "dev"], cwd=FRONTEND_DIR, prefix="web")
        processes.append(("frontend", web_proc))
        wait_for_http("http://127.0.0.1:5173", "Frontend UI", proc=web_proc)

        print("\n" + "=" * 62, flush=True)
        print("  StockPilot is running!", flush=True)
        print("  - Frontend UI : http://localhost:5173", flush=True)
        print("  - Backend API : http://localhost:4000/health", flush=True)
        print("  - ML Docs     : http://localhost:8000/docs", flush=True)
        print("  Press Ctrl+C to stop all services.", flush=True)
        print("=" * 62 + "\n", flush=True)

        if args.open:
            webbrowser.open("http://localhost:5173")

        while True:
            for name, proc in processes:
                code = proc.poll()
                if code is not None:
                    raise RuntimeError(f"Service '{name}' exited unexpectedly with code {code}")
            time.sleep(1.0)

    except Exception as exc:
        log("runner", f"ERROR: {exc}")
        for name, proc in reversed(processes):
            stop_process_tree(proc, name)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
