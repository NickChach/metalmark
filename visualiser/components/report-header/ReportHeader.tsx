import styles from "./report-header.module.css";

interface ReportHeaderProps {
	repository: string;
	comparison: string;
	reportLabel?: string;
}

export function ReportHeader({ repository, comparison, reportLabel }: ReportHeaderProps) {
	return (
		<header>
			<div className={styles.masthead}>
				<span className={styles.mark} aria-hidden="true" />
				<h1>Metalmark</h1>
			</div>
			<div className={styles.context}>
				<strong>{repository}</strong>
				<span className={styles.comparison}>{comparison}</span>
				{reportLabel && <span className={styles.reportLabel}>{reportLabel}</span>}
			</div>
		</header>
	);
}
