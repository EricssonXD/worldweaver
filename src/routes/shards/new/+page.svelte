<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Field from '$lib/components/ui/field';
	import { Separator } from '$lib/components/ui/separator';
	import { untrack } from 'svelte';

	let { data, form } = $props();
	let driver = $state(untrack(() => data.drivers[0]?.id ?? 'minecraft.paper'));
</script>

<div class="p-6 max-w-2xl mx-auto">
	<a href="/shards" class="text-sm text-muted-foreground hover:underline mb-4 inline-block">&larr; Back to Shards</a>

	<Card.Root>
		<Card.Header>
			<Card.Title>Create Minecraft Shard</Card.Title>
			<Card.Description>Start a new Paper Minecraft server</Card.Description>
		</Card.Header>

		<Card.Content>
			{#if form?.message}
				<div class="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm">
					{form.message}
				</div>
			{/if}

			<form method="post" class="space-y-4">
				<Field.Field>
					<Field.FieldLabel for="driver">Server Type</Field.FieldLabel>
					<select
						id="driver"
						name="driver"
						bind:value={driver}
						class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
					>
						{#each data.drivers as d}
							<option value={d.id}>{d.displayName}</option>
						{/each}
					</select>
				</Field.Field>

				<Field.FieldGroup class="gap-4">
					<Field.Field>
						<Field.FieldLabel for="displayName">Display Name</Field.FieldLabel>
						<Input id="displayName" name="displayName" type="text" required placeholder="My Survival World" />
					</Field.Field>

					<Field.Field>
						<Field.FieldLabel for="slug">Folder Slug</Field.FieldLabel>
						<Input id="slug" name="slug" type="text" required placeholder="my-survival-world" />
						<Field.FieldDescription>Lowercase letters, numbers, and hyphens</Field.FieldDescription>
					</Field.Field>

					<Field.Field>
						<Field.FieldLabel for="minecraftVersion">Minecraft Version</Field.FieldLabel>
						<Input id="minecraftVersion" name="minecraftVersion" type="text" required placeholder="1.21.1" />
					</Field.Field>
				</Field.FieldGroup>

				<Separator />

				<Field.FieldGroup class="gap-4">
					<Field.Field>
						<Field.FieldLabel for="memoryMb">Memory (MB)</Field.FieldLabel>
						<Input id="memoryMb" name="memoryMb" type="number" value="2048" min="256" max="65536" />
					</Field.Field>

					<Field.Field>
						<Field.FieldLabel for="cpuLimit">CPU Cores</Field.FieldLabel>
						<Input id="cpuLimit" name="cpuLimit" type="number" value="2" min="1" max="64" />
					</Field.Field>

					<Field.Field>
						<Field.FieldLabel for="port">Port (0 = auto)</Field.FieldLabel>
						<Input id="port" name="port" type="number" value="0" min="0" max="65535" />
					</Field.Field>
				</Field.FieldGroup>

				<Separator />

				<Field.FieldGroup class="gap-4">
					<label class="flex items-center gap-2">
						<input type="checkbox" name="onlineMode" checked />
						<span class="text-sm">Online Mode</span>
					</label>

					<label class="flex items-center gap-2">
						<input type="checkbox" name="whitelistEnabled" />
						<span class="text-sm">Enable Whitelist</span>
					</label>
				</Field.FieldGroup>

				<div class="pt-4">
					<Button type="submit">Create Shard</Button>
				</div>
			</form>
		</Card.Content>
	</Card.Root>
</div>
