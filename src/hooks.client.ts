// The app traces nearly every step with console.log/info/debug. That helps while debugging and is noise otherwise:
// silenced unless localStorage 'kanban-debug' is '1' or the URL has ?debug. Warnings and errors always show.
// Loaded by SvelteKit before any page or store module, so it also covers logs written during startup.
let debug = false;
try {
	debug = localStorage.getItem('kanban-debug') === '1' || new URLSearchParams(location.search).has('debug');
} catch {
	// storage blocked: stay quiet
}
if (!debug) {
	const quiet = () => {};
	console.log = quiet;
	console.info = quiet;
	console.debug = quiet;
}
