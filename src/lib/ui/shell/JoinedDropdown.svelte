<script lang="ts" module>
	/** Counts the menus on the page, so each fill's gradient has its own id. */
	let made = 0;

	/**
	 * Look fix 1's auditions (#62): ?join=a|b|c|d|e picks how a menu joins its bar, ?glow=n|d|l|f|m|r the glow behind the
	 * screen, ?agent=k|s the Agent bar's tone (layout.css). Each holds for the tab until changed; =off goes back to today's look.
	 */
	const AUDITIONS = { join: ['a', 'b', 'c', 'd', 'e'], glow: ['n', 'd', 'l', 'f', 'm', 'r'], agent: ['k', 's'] } as const;
	let auditionsRead = false;
	function readAuditions() {
		if (auditionsRead || typeof window === 'undefined') return;
		auditionsRead = true;
		const params = new URL(window.location.href).searchParams;
		for (const [name, picks] of Object.entries(AUDITIONS)) {
			let pick = params.get(name);
			try {
				if (pick) sessionStorage.setItem(`csp-${name}`, pick);
				else pick = sessionStorage.getItem(`csp-${name}`);
			} catch {
				/* storage blocked: the URL alone decides */
			}
			if (pick && (picks as readonly string[]).includes(pick)) document.documentElement.dataset[name] = pick;
			else delete document.documentElement.dataset[name];
		}
	}
</script>

<script lang="ts">
	/**
	 * A menu that drops out of its bar as one shape (Shots look 2, GitHub #48 / V1S-526): the bar's tone leaves the
	 * bar with an inward curve, wraps the menu and curves back in; closed, the bar is straight again. Drawn as a tone
	 * only; the line round it is drawn too but stays clear until `--joined-line` (layout.css) is given a colour.
	 *
	 * Put it as a direct child of the bar (the bar positioned, nothing positioned in between), so it can measure the
	 * bar and draw across it. The fill fades from the bar's tone (--joined-tone) to a more see-through one
	 * (--joined-tone-end) towards the bottom; every joined menu has this look. Shared by the top bar's stage menu, the Agent bar and Add shot.
	 */
	import type { Snippet } from 'svelte';

	let {
		open = $bindable(false),
		trigger,
		width = 180,
		align = 'start',
		label,
		role = 'menu',
		baseline = false,
		children
	}: {
		open?: boolean;
		/** The button that opens it: where the shape leaves the bar, and a click on it is not a click elsewhere. */
		trigger: HTMLElement | undefined;
		/** The menu's width in px; the trigger's width when larger. */
		width?: number;
		/** Line the menu up with the trigger's start (less 8px), end (plus 8px) or centre. */
		align?: 'start' | 'end' | 'center';
		label: string;
		role?: 'menu' | 'dialog';
		/** Draw the bar's straight line while closed (only shows when `--joined-line` is on); one per bar. */
		baseline?: boolean;
		children: Snippet;
	} = $props();

	/** The fill's gradient id, one per menu on the page. */
	const fade = `joined-fade-${++made}`;
	readAuditions();
	const RADIUS = 9;
	const OPEN_MS = 190;
	const CLOSE_MS = 140;

	let root = $state<HTMLDivElement>();
	let menu = $state<HTMLDivElement>();
	let content = $state<HTMLDivElement>();
	/** The menu's drawn height: 0 closed, the content's height open, in between while it grows or folds. */
	let height = 0;
	let shown = $state(false);
	let stroke = $state('');
	let fill = $state('');
	let box = $state({ left: 0, top: 0, width: 0, height: 0 });
	let raf = 0;

	function geometry() {
		if (!root || !trigger) return null;
		const bar = root.getBoundingClientRect();
		const at = trigger.getBoundingClientRect();
		const W = bar.width;
		const H = bar.height - 0.5;
		const w = Math.min(Math.max(width, at.width), W - 2 * RADIUS - 4);
		const wanted = align === 'end' ? at.right - bar.left - w + 8 : align === 'center' ? at.left - bar.left + (at.width - w) / 2 : at.left - bar.left - 8;
		// The inward curve at each join: --joined-flare (layout.css), the corner radius when unset.
		const style = getComputedStyle(root);
		const flare = parseFloat(style.getPropertyValue('--joined-flare')) || RADIUS;
		// --joined-tab: 1 wraps the trigger too, so the open button and its menu are one piece (Look fix 1, c).
		const tab = style.getPropertyValue('--joined-tab').trim() === '1';
		const x = Math.max(flare + 2, Math.min(W - w - flare - 2, wanted));
		return { W, H, w, x, flare, tab, t: { left: at.left - bar.left, right: at.right - bar.left, top: at.top - bar.top } };
	}

	/** One frame of the shape at height h: the bar line dips in at both joins, runs round the menu and comes back. */
	function draw(h: number) {
		const g = geometry();
		if (!g) return;
		const { W, H, w, x, flare, tab, t } = g;
		if (h < 1) {
			stroke = `M0 ${H} H${W}`;
			fill = '';
			shown = false;
			return;
		}
		const rr = Math.min(RADIUS, h / 2);
		const j = Math.min(flare, h);
		const dip = `L${x - j} ${H} Q${x} ${H} ${x} ${H + j} L${x} ${H + h - rr} Q${x} ${H + h} ${x + rr} ${H + h} L${x + w - rr} ${H + h} Q${x + w} ${H + h} ${x + w} ${H + h - rr} L${x + w} ${H + j} Q${x + w} ${H} ${x + w + j} ${H}`;
		stroke = `M0 ${H} ${dip} L${W} ${H}`;
		fill = tab ? tabShape(H, h, x, w, t) : `M${x - j} ${H} ${dip} Z`;
		box = { left: x, top: H, width: w, height: h };
		shown = true;
	}

	/** The trigger and its menu as one piece: the trigger's rounded top, then at each side an inward curve from the
	 * trigger out along the bar's bottom and a rounded corner down into the menu (an S-curve when they are close). */
	function tabShape(H: number, h: number, x: number, w: number, t: { left: number; right: number; top: number }) {
		const r = 6;
		const rr = Math.min(RADIUS, h / 2);
		const f = Math.max(0, Math.min(8, H - t.top - r));
		const L = Math.min(x, t.left);
		const R = Math.max(x + w, t.right);
		const right = R - t.right >= f + rr
			? `L${t.right} ${H - f} Q${t.right} ${H} ${t.right + f} ${H} L${R - rr} ${H} Q${R} ${H} ${R} ${H + rr}`
			: `L${t.right} ${H - f} C${t.right} ${H} ${R} ${H} ${R} ${H + Math.min(f, h / 2)}`;
		const left = t.left - L >= f + rr
			? `L${L} ${H + rr} Q${L} ${H} ${L + rr} ${H} L${t.left - f} ${H} Q${t.left} ${H} ${t.left} ${H - f}`
			: `L${L} ${H + Math.min(f, h / 2)} C${L} ${H} ${t.left} ${H} ${t.left} ${H - f}`;
		return [
			`M${t.left} ${t.top + r} Q${t.left} ${t.top} ${t.left + r} ${t.top} L${t.right - r} ${t.top} Q${t.right} ${t.top} ${t.right} ${t.top + r}`,
			right,
			`L${R} ${H + h - rr} Q${R} ${H + h} ${R - rr} ${H + h} L${L + rr} ${H + h} Q${L} ${H + h} ${L} ${H + h - rr}`,
			left,
			'Z'
		].join(' ');
	}

	function animate(to: number, ms: number) {
		cancelAnimationFrame(raf);
		const from = height;
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const duration = reduce ? 0 : ms;
		const start = performance.now();
		const step = (now: number) => {
			const k = duration ? Math.min(1, (now - start) / duration) : 1;
			const eased = 1 - Math.pow(1 - k, 3);
			height = Math.max(0, from + (to - from) * eased);
			draw(height);
			if (k < 1) raf = requestAnimationFrame(step);
		};
		raf = requestAnimationFrame(step);
	}

	function contentHeight() {
		return content?.offsetHeight ?? 0;
	}

	$effect(() => {
		if (!root || !trigger) return;
		if (open) {
			// Measure first: the menu is laid out (invisible) at its full width before it grows.
			shown = true;
			const g = geometry();
			if (g) box = { left: g.x, top: g.H, width: g.w, height: 0 };
			requestAnimationFrame(() => {
				animate(contentHeight(), OPEN_MS);
				menu?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled), a, button:not(:disabled), input, textarea')?.focus({ preventScroll: true });
			});
		} else if (height > 0) {
			animate(0, CLOSE_MS);
		} else {
			draw(0);
		}
		return () => cancelAnimationFrame(raf);
	});

	// The bar can change width (a window resize, a column folding): redraw where the shape now is.
	$effect(() => {
		if (!root) return;
		const observer = new ResizeObserver(() => draw(open ? contentHeight() || height : height));
		observer.observe(root);
		if (content) observer.observe(content);
		return () => observer.disconnect();
	});

	function close(refocus: boolean) {
		open = false;
		if (refocus) trigger?.focus({ preventScroll: true });
	}

	function onPointerDown(event: PointerEvent) {
		if (!open) return;
		const target = event.target as Node | null;
		if (target && (menu?.contains(target) || trigger?.contains(target))) return;
		close(false);
	}

	function onKeydown(event: KeyboardEvent) {
		if (!open) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			close(true);
			return;
		}
		if (role !== 'menu' || !menu?.contains(document.activeElement)) return;
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
		const items = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')];
		if (!items.length) return;
		event.preventDefault();
		const at = items.indexOf(document.activeElement as HTMLElement);
		const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
		items[next].focus();
	}
</script>

<svelte:window onpointerdowncapture={onPointerDown} onkeydowncapture={onKeydown} />

<div class={['joined', open && 'open']} bind:this={root} aria-hidden={!shown ? 'true' : undefined}>
	<svg class="shape" aria-hidden="true">
		<!-- Opaque where it leaves the bar (the bar's own tone), more see-through towards the bottom. -->
		<defs><linearGradient id={fade} x1="0" y1="0" x2="0" y2="1"><stop class="top" offset="0" /><stop class="mid" offset="0.3" /><stop class="end" offset="1" /></linearGradient></defs>
		{#if fill}<path class="fill" d={fill} fill="url(#{fade})" />{/if}
		{#if fill || baseline}<path class="line" d={stroke} />{/if}
	</svg>
	<div
		class="drop"
		bind:this={menu}
		{role}
		aria-label={label}
		hidden={!shown}
		style:left="{box.left}px"
		style:top="{box.top}px"
		style:width="{box.width}px"
		style:height="{box.height}px"
	>
		<div class="content" bind:this={content}>{@render children()}</div>
	</div>
</div>

<style>
	/* Covers the bar without being positioned against anything else, so the shape sits behind the bar's own
	   buttons (z-index -1 in the bar's stacking context) and the menu above everything in it. */
	.joined { position: absolute; inset: 0; pointer-events: none; }
	.shape { position: absolute; left: 0; top: 0; z-index: -1; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
	.top { stop-color: var(--joined-tone); }
	.mid { stop-color: var(--joined-tone-mid); }
	.end { stop-color: var(--joined-tone-end); }
	.line { fill: none; stroke: var(--joined-line); stroke-width: 1; }
	/* With the line on, a bar shows one line: the open shape's, not the closed baseline crossing its mouth. */
	:global(*:has(> .joined.open)) > .joined:not(.open) .line { display: none; }
	.drop { position: absolute; z-index: 2; overflow: hidden; border-radius: 0 0 var(--joined-radius) var(--joined-radius); pointer-events: auto; backdrop-filter: blur(22px) saturate(1.25); -webkit-backdrop-filter: blur(22px) saturate(1.25); }
	/* Never taller than the window below the bar; a long menu scrolls inside. */
	.content { max-height: calc(100dvh - 56px); overflow-y: auto; overscroll-behavior: contain; }
	.drop[hidden] { display: block; visibility: hidden; pointer-events: none; }
</style>
