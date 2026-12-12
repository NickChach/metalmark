"use client";

import { useEffect, useState } from "react";
import { loadDashboard, type Dashboard } from "../../report-model/load-repository-report";
import { ProjectWorkspace } from "../project-workspace/ProjectWorkspace";
import { ReportHeader } from "../report-header/ReportHeader";
import styles from "./project-dashboard.module.css";

export function ProjectDashboard() {
	const [dashboard, setDashboard] = useState<Dashboard | "failed">();

	useEffect(() => {
		const controller = new AbortController();
		loadDashboard(controller.signal).then(
			result => { if (!controller.signal.aborted) setDashboard(result); },
			() => { if (!controller.signal.aborted) setDashboard("failed"); },
		);
		return () => controller.abort();
	}, []);

	if (!dashboard || dashboard === "failed") {
		return (
			<>
				<ReportHeader repository="Local project" comparison="Project explorer" />
				{dashboard === "failed" ? (
					<p className={styles.message} role="alert">
						Metalmark could not analyse this project. Check the selected tsconfig and the server output.
					</p>
				) : (
					<p className={styles.message} role="status">Analysing project…</p>
				)}
			</>
		);
	}

	return (
		<>
			<ReportHeader
				repository={dashboard.project.name}
				comparison="Project explorer"
				reportLabel={dashboard.sample ? "Sample report" : undefined}
			/>
			<ProjectWorkspace project={dashboard.project} comparison={dashboard.comparison} />
		</>
	);
}
