import { Handle, Position } from "@xyflow/react";
import type { NodeProps } from "@xyflow/react";
import type { SymbolNode } from "../impact-canvas/flow-graph";
import styles from "./symbol-button.module.css";

export function SymbolButton({ id, data }: NodeProps<SymbolNode>) {
	const { name, label, inPath, selected, onSelect } = data;

	return (
		<>
			<Handle id="top" type="source" position={Position.Top} className={styles.handle} />
			<Handle id="bottom" type="source" position={Position.Bottom} className={styles.handle} />
			<button
				className={styles.node}
				type="button"
				title={data.title ?? name}
				data-changed={data.changed}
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
