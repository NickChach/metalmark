import styles from "./page.module.css";
import { sampleReport } from "./visualiser/sample-report";
import { VisualiserWorkspace } from "./visualiser/visualiser-workspace";

export default function Home() {
	return (
		<main className={styles.page}>
			<header className={styles.masthead}>
				<span className={styles.mark} aria-hidden="true" />
				<h1>Metalmark</h1>
			</header>

			<div className={styles.context}>
				<strong>{sampleReport.repository}</strong>
				<span className={styles.comparison}>{sampleReport.comparison}</span>
				<span className={styles.sampleLabel}>Sample report</span>
			</div>

			<VisualiserWorkspace report={sampleReport} initialSymbolId="checkout" />
		</main>
	);
}
