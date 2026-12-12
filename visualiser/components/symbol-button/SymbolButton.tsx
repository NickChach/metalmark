import { Handle, Position } from "@xyflow/react";
import type { Node, NodeProps } from "@xyflow/react";
import styles from "./symbol-button.module.css";

export type SymbolNode = Node<{
	name: string;
	label?: string;
	status?: string;
	title?: string;
	distance: number;
	inPath: boolean;
	selected: boolean;
	onSelect: (id: string) => void;
}, "symbol">;

export function SymbolButton({ id, data }: NodeProps<SymbolNode>) {
	const { name, distance, inPath, selected, onSelect } = data;
	const label = data.label ?? (distance === 0 ? "Changed" : distance === 1 ? "Direct" : "Transitive");

	return (
		<>
			<Handle id="top" type="source" position={Position.Top} className={styles.handle} />
			<Handle id="bottom" type="source" position={Position.Bottom} className={styles.handle} />
			<button
				className={styles.node}
				type="button"
				title={data.title ?? name}
				data-changed={!!data.status || label === "Changed"}
				data-in-path={inPath}
				aria-pressed={selected}
				onClick={() => onSelect(id)}
			>
				<strong>{name}</strong>
				<span>{label}{data.status && " · " + data.status}</span>
			</button>
			<Handle id="top" type="target" position={Position.Top} className={styles.handle} />
			<Handle id="bottom" type="target" position={Position.Bottom} className={styles.handle} />
		</>
	);
}
