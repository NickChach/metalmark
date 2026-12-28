import { callRange, destinations, reasons } from "../../report-model/call-view";
import type { CallSite } from "../../report-model/report";
import styles from "./call-evidence.module.css";

type Evidence = NonNullable<CallSite["evidence"]>;
type Signature = NonNullable<Evidence["signature"]>;

interface CallEvidenceProps {
	site: CallSite;
	onExplore?: () => void;
}

function signatureLocation({ file, line, column }: Signature) {
	return `${file}:${line}:${column}`;
}

function SignatureDetails({ signature }: { signature: Signature }) {
	return (
		<div className={styles.signature}>
			<strong>{signature.name} {signature.kind}</strong>
			<p>{destinations[signature.origin]}</p>
			{signature.module && <p>Module <code>{signature.module}</code></p>}
			{signature.package && <p>Package <code>{signature.package}</code></p>}
			<code>{signatureLocation(signature)}</code>
		</div>
	);
}

export function CallEvidence({ site, onExplore }: CallEvidenceProps) {
	const { evidence } = site;
	const { declaration, signature, signatureCandidates } = evidence ?? {};
	const facts = [
		["Destination", destinations[site.destination]],
		["Missing edge reason", reasons[site.reason]],
		["Enclosing symbol", site.from ?? "No recorded symbol"],
		["Evidence basis", evidence?.basis],
		["Module", evidence?.module],
		["Package", evidence?.package],
		["Declaration", declaration && `${declaration.file}:${declaration.line}:${declaration.column}`],
	];

	return (
		<aside className={styles.evidence} aria-label="Call evidence">
			<h3>Call evidence</h3>
			<code>{callRange(site)}</code>
			<dl>
				{facts.map(([label, value]) => value && (
					<div key={label}>
						<dt>{label}</dt>
						<dd>{value}</dd>
					</div>
				))}
			</dl>
			{onExplore && <button type="button" onClick={onExplore}>Explore enclosing symbol</button>}
			{(signature || !!signatureCandidates?.length) && (
				<p>Signatures describe the compiler’s type information. The runtime implementation can differ.</p>
			)}
			{signature && (
				<section>
					<h4>Selected signature</h4>
					<SignatureDetails signature={signature} />
				</section>
			)}
			{!!signatureCandidates?.length && (
				<section>
					<h4>Candidate signatures ({signatureCandidates.length})</h4>
					{signatureCandidates.map(candidate => (
						<SignatureDetails key={signatureLocation(candidate)} signature={candidate} />
					))}
				</section>
			)}
		</aside>
	);
}
