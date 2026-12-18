.PHONY: demo test serve schedule users ui ui-dev ui-test e2e check clean
PY ?= python3

demo:            ## run the mock pipeline end to end (no network, no credentials)
	$(PY) -m app.cli demo

users:           ## create the three demo sign-ins (prompts once for a password)
	$(PY) -m app.cli user demo

serve:           ## start the web app on http://127.0.0.1:8765
	$(PY) -m app.cli serve

schedule:
	$(PY) -m app.cli schedule

test:            ## Python tests: pipeline, guardrails, auth, API, assistant
	$(PY) -m pytest -q

ui:              ## rebuild the interface into app/web/dist (needs Node 20+)
	cd web && npm ci && npm run build

ui-dev:          ## interface dev server with hot reload (proxies /api to :8765)
	cd web && npm run dev

ui-test:         ## interface unit tests
	cd web && npm test

e2e:             ## rebuild the interface, then browser tests against a throwaway server and data directory
	cd web && npm run build && npm run e2e

check: test ui-test e2e

clean:
	rm -rf data
