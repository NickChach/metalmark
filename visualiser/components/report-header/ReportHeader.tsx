import { Goldman } from "next/font/google";
import styles from "./report-header.module.css";

interface ReportHeaderProps {
	repository: string;
	comparison: string;
	reportLabel?: string;
}

const goldman = Goldman({
	weight: ["400"],
	subsets: ["latin"],
});

export function ReportHeader({ repository, comparison, reportLabel }: ReportHeaderProps) {
	return (
		<header>
			<div className={styles.masthead}>
				<span className={styles.mark} aria-hidden="true" />
				<h1 className={goldman.className}>Metalmark</h1>
			</div>
			<div className={styles.context}>
				<strong>{repository}</strong>
				<span className={styles.comparison}>{comparison}</span>
				{reportLabel && <span className={styles.reportLabel}>{reportLabel}</span>}
			</div>
		</header>
	);
}
