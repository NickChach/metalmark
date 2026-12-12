import { useEffect, useMemo, useRef } from "react";
import { projectTree, type TreeFolder } from "../../report-model/project-graph";
import type { ProjectNode } from "../../report-model/report";
import styles from "./project-tree.module.css";

interface ProjectTreeProps {
	nodes: ProjectNode[];
	focus: ProjectNode;
	status: ReadonlyMap<string, string>;
	query: string;
	onQuery: (query: string) => void;
	onFocus: (id: string) => void;
}

export function ProjectTree({ nodes, focus, status, query, onQuery, onFocus }: ProjectTreeProps) {
	const { root, other } = useMemo(() => projectTree(nodes), [nodes]);
	const term = query.trim().toLowerCase();
	const list = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const panel = list.current;
		if (!panel) return;
		if (term) {
			panel.scrollTop = 0;
			return;
		}
		const entry = panel.querySelector('button[aria-pressed="true"]');
		if (!entry) return;
		for (let parent = entry.closest("details"); parent; parent = parent.parentElement?.closest("details") ?? null) {
			parent.open = true;
		}
		const bounds = panel.getBoundingClientRect();
		const item = entry.getBoundingClientRect();
		if (item.top < bounds.top || item.bottom > bounds.bottom) {
			panel.scrollTop += item.top - bounds.top - bounds.height / 2;
		}
	}, [focus.id, term]);
	const matches = term && nodes.filter(node =>
		[node.name, node.file, node.kind, node.id].some(value => value?.toLowerCase().includes(term)));

	function entry(node: ProjectNode) {
		const location = [node.file, node.line].filter(Boolean).join(":");
		return (
			<button key={node.id} type="button" aria-pressed={focus.id === node.id} onClick={() => onFocus(node.id)}
				aria-label={node.kind === "file" ? "File dependencies for " + node.file : undefined}
				title={node.id}>
				{node.kind === "file" ? "File dependencies" : node.name}
				{status.has(node.id) && <b>{status.get(node.id)}</b>}
				<small>{node.kind}{term && location && " · " + location}</small>
			</button>
		);
	}

	function contents(folder: TreeFolder, prefix: string) {
		return (
			<div className={styles.branch}>
				{Array.from(folder.folders, ([name, child]) => {
					const path = prefix + name + "/";
					return (
						<details key={path} open={focus.file?.startsWith(path)}>
							<summary>{name}</summary>
							{contents(child, path)}
						</details>
					);
				})}
				{Array.from(folder.files, ([file, items]) => {
					const badges = new Set(items.map(item => status.get(item.id)).filter(Boolean));
					return (
						<details key={file} open={focus.file === file}>
							<summary title={file}>
								{file.split("/").at(-1)}
								{badges.size > 0 && <b>{[...badges].join(" ")}</b>}
							</summary>
							{items.map(entry)}
						</details>
					);
				})}
			</div>
		);
	}

	return (
		<aside className={styles.tree} aria-label="Project files">
			<label>
				Search project
				<input type="search" placeholder="Symbol or file" value={query} onChange={event => onQuery(event.target.value)} />
			</label>
			<div className={styles.list} ref={list}>
				{matches ? (
					<>
						<p role="status">{matches.length} {matches.length === 1 ? "match" : "matches"}</p>
						{matches.map(entry)}
					</>
				) : (
					<>
						{contents(root, "")}
						{other.length > 0 && (
							<details open={!focus.file}>
								<summary>Packages and channels</summary>
								{other.map(entry)}
							</details>
						)}
					</>
				)}
			</div>
		</aside>
	);
}
