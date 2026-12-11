<script lang="ts" module>
	import { cn, type WithElementRef } from "$lib/utils.js";
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from "svelte/elements";
	import { type VariantProps, tv } from "tailwind-variants";

	export const buttonVariants = tv({
		// R2.1-10: every variant used to carry `border-2` plus a coloured glow
		// (`hover:shadow-[0_0_12px_rgba(96,165,250,…)]`) and a blue hover border,
		// so a row of buttons read as a set of neon boxes fighting the card
		// shadows. One 1px border, one shadow and one focus outline now apply to
		// all of them; the accent is the fill, not the outline.
		base: "focus-visible:outline-hidden focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-[background-color,border-color,color,box-shadow] duration-150 outline-none disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
		variants: {
			variant: {
				default:
					"bg-primary text-primary-foreground shadow-xs border border-transparent hover:bg-primary/90",
				destructive:
					"bg-destructive hover:bg-destructive/90 focus-visible:outline-destructive/60 text-white shadow-xs border border-transparent",
				outline:
					"bg-card text-foreground border border-border shadow-xs hover:bg-accent hover:text-accent-foreground",
				secondary:
					"bg-secondary text-secondary-foreground border border-transparent shadow-xs hover:bg-secondary/80",
				ghost: "text-muted-foreground hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/60",
				link: "text-primary underline-offset-4 hover:underline",
				"ghost-border":
					"border border-border bg-card text-muted-foreground hover:bg-accent hover:text-accent-foreground",
			},
			size: {
				default: "h-8 px-3 py-1.5 has-[>svg]:px-2.5 text-sm",
				sm: "h-7 gap-1.5 rounded-md px-2.5 text-xs has-[>svg]:px-2",
				xs: "h-6 gap-1 rounded px-2 text-xs has-[>svg]:px-1.5",
				lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
				icon: "size-8",
				"icon-sm": "size-7",
				"icon-lg": "size-10",
			},
		},
		defaultVariants: {
			variant: "default",
			size: "default",
		},
	});

	export type ButtonVariant = VariantProps<typeof buttonVariants>["variant"];
	export type ButtonSize = VariantProps<typeof buttonVariants>["size"];

	export type ButtonProps = WithElementRef<HTMLButtonAttributes> &
		WithElementRef<HTMLAnchorAttributes> & {
			variant?: ButtonVariant;
			size?: ButtonSize;
		};
</script>

<script lang="ts">
	let {
		class: className,
		variant = "default",
		size = "default",
		ref = $bindable(null),
		href = undefined,
		type = "button",
		disabled,
		children,
		...restProps
	}: ButtonProps = $props();
</script>

{#if href}
	<a
		bind:this={ref}
		data-slot="button"
		class={cn(buttonVariants({ variant, size }), className)}
		href={disabled ? undefined : href}
		aria-disabled={disabled}
		role={disabled ? "link" : undefined}
		tabindex={disabled ? -1 : undefined}
		{...restProps}
	>
		{@render children?.()}
	</a>
{:else}
	<button
		bind:this={ref}
		data-slot="button"
		class={cn(buttonVariants({ variant, size }), className)}
		{type}
		{disabled}
		{...restProps}
	>
		{@render children?.()}
	</button>
{/if}
