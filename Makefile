.PHONY: demo test serve schedule clean
PY ?= python3

demo:
	$(PY) -m app.cli demo

test:
	$(PY) -m pytest -q

serve:
	$(PY) -m app.cli serve

schedule:
	$(PY) -m app.cli schedule

clean:
	rm -rf data
