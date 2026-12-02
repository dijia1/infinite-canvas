import { SharedCanvasViewer } from "@/features/canvas/shared-canvas-viewer";

export default async function Page({ params }: { params: Promise<{ owner: string; id: string }> }) {
    const { owner, id } = await params;
    return <SharedCanvasViewer key={JSON.stringify([owner, id])} ownerUid={owner} projectId={id} />;
}
