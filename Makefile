.PHONY: check check-all

check:
	npm ci --ignore-scripts
	npm test
	npm run typecheck

check-all: check
	python3 -c "import ast, pathlib; ast.parse(pathlib.Path('benchmark.py').read_text())"
