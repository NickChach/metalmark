import { callRange, destinations, reasons, type EvidenceSite, type Implementation } from "../../report-model/call-view";
import type { CallSite } from "../../report-model/report";
import styles from "./call-evidence.module.css";

type Evidence = NonNullable<CallSite["evidence"]>;
type Signature = NonNullable<Evidence["signature"]>;

interface CallEvidenceProps {
	site: EvidenceSite;
	implementation?: Implementation;
	onExplore?: () => void;
}

function sourceLocation({ file, line, column }: Pick<Signature, "file" | "line" | "column">) {
	return `${file}:${line}:${column}`;
}

function SignatureDetails({ signature }: { signature: Signature }) {
	return (
		<div className={styles.signature}>
			<strong>{signature.name} {signature.kind}</strong>
			<p>{destinations[signature.origin]}</p>
			{signature.module && <p>Module <code>{signature.module}</code></p>}
			{signature.package && <p>Package <code>{signature.package}</code></p>}
			<code>{sourceLocation(signature)}</code>
		</div>
	);
}

function ImplementationDetails({ group }: { group: Implementation }) {
	return (
		<section>
			<h4>Candidate implementations ({group.candidates.length})</h4>
			<dl>
				<div><dt>Resolution</dt><dd>{group.resolution}</dd></div>
				<div><dt>Exhaustive</dt><dd>{group.exhaustive ? "Yes" : "No"}</dd></div>
				<div><dt>Implementation basis</dt><dd>{group.basis}</dd></div>
				{!!group.limitations?.length && <div><dt>Limitations</dt><dd>{group.limitations.join(", ")}</dd></div>}
			</dl>
			{group.candidates.map(candidate => (
				<div className={styles.signature} key={candidate.id}>
					<strong>{candidate.id}</strong>
					<code>{sourceLocation(candidate)}</code>
				</div>
			))}
		</section>
	);
}

export function CallEvidence({ site, implementation, onExplore }: CallEvidenceProps) {
	const evidence = "reason" in site ? site.evidence : undefined;
	const { declaration, signature, signatureCandidates } = evidence ?? {};
	const facts: [string, string | false | undefined][] = [
		["Destination", "destination" in site && destinations[site.destination]],
		["Missing edge reason", "reason" in site && reasons[site.reason]],
		["Enclosing symbol", site.from ?? "No recorded symbol"],
		["Evidence basis", "global" in site ? site.basis : evidence?.basis],
		["Global binding", "global" in site ? site.global : evidence?.global],
		["Local alias", "to" in site && site.to],
		["Well-known symbol", evidence?.wellKnownSymbol && `Symbol.${evidence.wellKnownSymbol}`],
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
			{implementation && <ImplementationDetails group={implementation} />}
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
						<SignatureDetails key={sourceLocation(candidate)} signature={candidate} />
					))}
				</section>
			)}
		</aside>
	);
}
