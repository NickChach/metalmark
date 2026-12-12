import type { ProjectIndex } from "../../report-model/project-graph";
import styles from "./project-cycles.module.css";

interface ProjectCyclesProps {
	index: ProjectIndex;
	status: ReadonlyMap<string, string>;
	onFocus: (id: string) => void;
}

export function ProjectCycles({ index, status, onFocus }: ProjectCyclesProps) {
	return (
		<section className={styles.cycles} aria-label="Project cycles">
			<h2>Circular dependencies</h2>
			{!index.cycles.length && <p>No cycles in this project.</p>}
			{index.cycles.map(({ members, kinds }) => (
				<article key={members[0]}>
					<h3>{members.length === 1 ? "Self-reference" : members.length + " members"} · {kinds.join(", ")}</h3>
					{members.map(id => {
						const node = index.byId.get(id)!;
						return (
							<button type="button" key={id} onClick={() => onFocus(id)}>
								{node.name} {status.get(id)}
								<small>{node.kind}{node.line && " · " + node.file + ":" + node.line}</small>
							</button>
						);
					})}
				</article>
			))}
		</section>
	);
}
