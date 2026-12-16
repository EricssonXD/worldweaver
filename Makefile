.PHONY: dev release patch

dev:
	bun run dev

release:
	./scripts/release.sh patch

patch:
	@:
