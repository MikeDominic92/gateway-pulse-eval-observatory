# GatewayPulse reviewer contract.
#   make verify     Python gates + browser build (no Docker, no network beyond npm ci)
#   make e2e        Playwright against the browser-mode build served by vite preview
#   make verify-pg  PostgreSQL 16 stack via docker compose, health and seed parity
#   make diagram    regenerate docs/architecture*.svg and docs/arch-{light,dark}.png

PYTHON ?= python
PREVIEW_URL ?= http://127.0.0.1:4173

.PHONY: verify python-gates frontend-build e2e verify-pg pg-down diagram

verify: python-gates frontend-build
	@echo "verify: all gates passed"

python-gates:
	$(PYTHON) -m pytest backend/tests -q -rs
	$(PYTHON) evals/run_eval.py
	$(PYTHON) scripts/generate_svg_diagram.py --check
	$(PYTHON) scripts/check_confidentiality.py
	$(PYTHON) scripts/check_slop.py
	@git diff --exit-code -- evals/results/latest.json golden/results.json \
		|| (echo "eval output drifted from the committed files"; exit 1)

frontend-build:
	cd frontend && npm ci && npm run typecheck && VITE_APP_MODE=browser npm run build
	@test -z "$$(find frontend/dist -name '*.map')" || (echo "source maps found in frontend/dist"; exit 1)
	$(PYTHON) scripts/check_slop.py --quiet

e2e: frontend-build
	cd e2e && npm ci && npx playwright install chromium
	cd frontend && (npm run preview > $(CURDIR)/.preview.log 2>&1 & echo $$! > $(CURDIR)/.preview.pid)
	@for i in $$(seq 1 30); do curl -fsS $(PREVIEW_URL) > /dev/null && break; sleep 1; done
	cd e2e && BASE_URL=$(PREVIEW_URL) npx playwright test; status=$$?; \
		kill $$(cat $(CURDIR)/.preview.pid) 2>/dev/null; rm -f $(CURDIR)/.preview.pid $(CURDIR)/.preview.log; \
		exit $$status

# Brings up postgres 16 + pgvector, the API and the web build, then checks the API is
# really on PostgreSQL and seeded from 20261207. backend/tests always run on an isolated
# temp SQLite database; a pg-marked parity suite would be gated behind REQUIRE_PG=1 so a
# missing database fails loudly instead of skipping.
verify-pg:
	docker compose up --build --wait
	curl -fsS http://127.0.0.1:8000/api/health | $(PYTHON) -c "import json,sys; h=json.load(sys.stdin); \
		assert h['db_dialect'] == 'postgresql', h['db_dialect']; assert h['seed'] == 20261207; \
		assert h['counts']['request_traces'] == 300, h['counts']; print('verify-pg: PostgreSQL 16 seeded OK', h['counts'])"
	curl -fsS http://127.0.0.1:8080/ > /dev/null && echo "verify-pg: web on :8080 OK"

pg-down:
	docker compose down -v

diagram:
	$(PYTHON) scripts/generate_svg_diagram.py
	$(PYTHON) scripts/render_arch_png.py
