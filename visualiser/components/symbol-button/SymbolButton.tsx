import { Handle, Position } from "@xyflow/react";
import type { Node, NodeProps } from "@xyflow/react";
import styles from "./symbol-button.module.css";

export type SymbolNode = Node<{
	name: string;
	distance: number;
	inPath: boolean;
	selected: boolean;
	onSelect: (id: string) => void;
}, "symbol">;

export function SymbolButton({ id, data }: NodeProps<SymbolNode>) {
	const { name, distance, inPath, selected, onSelect } = data;
	const label = distance === 0 ? "Changed" : distance === 1 ? "Direct" : "Transitive";

	return (
		<>
			<Handle type="source" position={Position.Top} className={styles.handle} />
			<button
				className={styles.node}
				type="button"
				data-changed={distance === 0}
				data-in-path={inPath}
				aria-pressed={selected}
				onClick={() => onSelect(id)}
			>
				<strong>{name}</strong>
				<span>{label}</span>
			</button>
			<Handle type="target" position={Position.Bottom} className={styles.handle} />
		</>
	);
}
