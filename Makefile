.PHONY: help dev release patch

help:
	@printf 'Available commands:\n  make dev            Start the development server\n  make release patch  Publish a patch release\n'

dev:
	bun run dev

release:
	./scripts/release.sh patch

patch:
	@:
