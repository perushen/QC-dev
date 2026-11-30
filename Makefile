.PHONY: demo test serve clean
PY ?= python3

demo:
	$(PY) -m app.cli demo

test:
	$(PY) -m pytest -q

serve:
	$(PY) -m app.cli serve

clean:
	rm -rf data
