import styles from "./report-view-switcher.module.css";

interface ReportViewSwitcherProps<View extends string> {
	views: readonly { id: View; label: string; panelId: string }[];
	selectedView: View;
	onSelect: (view: View) => void;
}

export function ReportViewSwitcher<View extends string>({
	views,
	selectedView,
	onSelect,
}: ReportViewSwitcherProps<View>) {
	return (
		<div className={styles.views} role="group" aria-label="Report view">
			{views.map(({ id, label, panelId }) => (
				<button
					key={id}
					className={styles.view}
					type="button"
					aria-pressed={id === selectedView}
					aria-controls={panelId}
					onClick={() => onSelect(id)}
				>
					{label}
				</button>
			))}
		</div>
	);
}
