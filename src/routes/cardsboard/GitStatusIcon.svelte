<script lang="ts">
	import type { IssueStatus } from '$lib/classes/BoardModel';
	import { ISSUE } from '$lib/nostr/gitIssues';
	import GitPullRequestIcon from '@lucide/svelte/icons/git-pull-request';
	import GitMergeIcon from '@lucide/svelte/icons/git-merge';
	import GitPullRequestClosedIcon from '@lucide/svelte/icons/git-pull-request-closed';
	import GitPullRequestDraftIcon from '@lucide/svelte/icons/git-pull-request-draft';
	import CircleDotIcon from '@lucide/svelte/icons/circle-dot';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import CircleSlashIcon from '@lucide/svelte/icons/circle-slash';
	import CircleDashedIcon from '@lucide/svelte/icons/circle-dashed';

	let { status, kind, class: className = 'h-3 w-3' }: { status: IssueStatus; kind: number; class?: string } = $props();

	// GitHub's colours: open green, merged/resolved purple, closed red (PR) or grey (issue), draft grey
	const OPEN = 'text-green-600 dark:text-green-400';
	const DONE = 'text-purple-600 dark:text-purple-400';
	const GREY = 'text-muted-foreground';
	const pr = {
		open: { Icon: GitPullRequestIcon, color: OPEN },
		resolved: { Icon: GitMergeIcon, color: DONE },
		closed: { Icon: GitPullRequestClosedIcon, color: 'text-red-600 dark:text-red-400' },
		draft: { Icon: GitPullRequestDraftIcon, color: GREY }
	};
	const issue = {
		open: { Icon: CircleDotIcon, color: OPEN },
		resolved: { Icon: CircleCheckIcon, color: DONE },
		closed: { Icon: CircleSlashIcon, color: GREY },
		draft: { Icon: CircleDashedIcon, color: GREY }
	};
	const { Icon, color } = $derived((kind === ISSUE ? issue : pr)[status]);
</script>

<Icon class="{className} {color} shrink-0" aria-hidden="true" />
