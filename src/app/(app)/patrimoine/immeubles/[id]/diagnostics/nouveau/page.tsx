import { DiagnosticForm } from "./diagnostic-form";

export default async function NouveauDiagnosticPage({ params }: { params: Promise<{ id: string }> }) {
  return <DiagnosticForm buildingId={(await params).id} />;
}
