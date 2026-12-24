.PHONY: install dev api web test demo eval tune docker

# Sample data, one-click staff sign-in and on-screen codes for local runs.
DEMO_MODE ?= true

install:  ## Install backend and frontend dependencies
	cd backend && uv sync
	cd frontend && npm ci

dev:  ## Run API (:8000) and web app (:5173) together
	@trap 'kill 0' INT TERM; \
	(cd backend && DEMO_MODE=$(DEMO_MODE) uv run uvicorn app.main:app --reload --port 8000) & \
	(cd frontend && npm run dev) & \
	wait

api:
	cd backend && DEMO_MODE=$(DEMO_MODE) uv run uvicorn app.main:app --reload --port 8000

web:
	cd frontend && npm run dev

test:  ## Backend and frontend tests, type-check and build
	cd backend && uv run pytest -q
	cd frontend && npm test && npm run build

demo:  ## Build the static live demo into frontend/demo-dist and compare it with the server
	cd backend && uv run python -m demo.export && uv run python -m demo.record
	cd frontend && npm run test:demo && npm run build:demo

eval:  ## Measure NLP quality on the held-out test set (writes backend/eval/results.md)
	cd backend && uv run python -m eval.run_eval

tune:  ## Grid-search thresholds and weights on the dev set
	cd backend && uv run python -m eval.tune

docker:  ## Build and run everything in one container on :8000
	docker compose up --build
