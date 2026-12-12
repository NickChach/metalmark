import { connection } from "next/server";
import styles from "./page.module.css";
import { sampleComparison, sampleProject } from "../report-model/sample-report";
import { loadComparison, loadProject } from "../report-model/load-repository-report";
import { ReportHeader } from "../components/report-header/ReportHeader";
import { ProjectWorkspace } from "../components/project-workspace/ProjectWorkspace";

export default async function Home() {
	await connection();
	const config = process.env.METALMARK_PROJECT;
	const project = config ? await loadProject(config).catch(error => {
		console.error(error instanceof Error ? error.message : error);
		return undefined;
	}) : sampleProject;

	if (!project) {
		return (
			<main className={styles.page}>
				<ReportHeader repository="Local project" comparison="Project explorer" />
				<p className={styles.message} role="alert">
					Metalmark could not analyse this project. Check the selected tsconfig and the server output.
				</p>
			</main>
		);
	}

	return (
		<main className={styles.page}>
			<ReportHeader repository={project.name} comparison="Project explorer" reportLabel={config ? undefined : "Sample report"} />
			<ProjectWorkspace project={project} comparison={config ? loadComparison(config) : Promise.resolve(sampleComparison)} />
		</main>
	);
}
