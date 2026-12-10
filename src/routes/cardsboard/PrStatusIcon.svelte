<script lang="ts">
	import type { IssueStatus } from '$lib/classes/BoardModel';
	import GitPullRequestIcon from '@lucide/svelte/icons/git-pull-request';
	import GitMergeIcon from '@lucide/svelte/icons/git-merge';
	import GitPullRequestClosedIcon from '@lucide/svelte/icons/git-pull-request-closed';
	import GitPullRequestDraftIcon from '@lucide/svelte/icons/git-pull-request-draft';

	let { status, class: className = 'h-3 w-3' }: { status: IssueStatus; class?: string } = $props();

	// GitHub's colours: open green, merged purple, closed red, draft grey
	const look = {
		open: { Icon: GitPullRequestIcon, color: 'text-green-600 dark:text-green-400' },
		resolved: { Icon: GitMergeIcon, color: 'text-purple-600 dark:text-purple-400' },
		closed: { Icon: GitPullRequestClosedIcon, color: 'text-red-600 dark:text-red-400' },
		draft: { Icon: GitPullRequestDraftIcon, color: 'text-muted-foreground' }
	};
	const { Icon, color } = $derived(look[status]);
</script>

<Icon class="{className} {color} shrink-0" aria-hidden="true" />
