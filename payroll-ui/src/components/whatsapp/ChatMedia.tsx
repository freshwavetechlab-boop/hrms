// Adapted from Frevo Business for a single employee conversation.
import { getBlob } from "../../services/apiClient";
import { Button, Group, Modal, Text } from "@mantine/core";
import {
	IconDownload,
	IconExternalLink,
	IconFile,
	IconFileTypePdf,
	IconPhoto,
	IconRefresh,
	IconVolume,
} from "@tabler/icons-react";
import { useLayoutEffect, useRef, useState } from "react";
import "./ChatMedia.css";

export type WhatsAppMessageMedia = {
	kind: "image" | "video" | "audio" | "document" | "sticker" | "unsupported";
	mimetype?: string;
	filename?: string;
	size_bytes?: number;
	url?: string;
	download_url?: string;
	unavailable_reason?: string;
	is_view_once?: boolean;
};

const mediaName = (kind: WhatsAppMessageMedia["kind"]) =>
	({
		image: "Photo",
		video: "Video",
		audio: "Audio message",
		document: "Document",
		sticker: "Sticker",
		unsupported: "Attachment",
	})[kind];
const sizeLabel = (bytes?: number) => {
	if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0)
		return "";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024)
		return `${(bytes / 1024).toLocaleString("en-IN", { maximumFractionDigits: 1 })} KB`;
	return `${(bytes / (1024 * 1024)).toLocaleString("en-IN", { maximumFractionDigits: 1 })} MB`;
};

function LoadedMedia({
	media,
	onLayout,
}: {
	media: WhatsAppMessageMedia;
	onLayout?: () => void;
}) {
	const [failed, setFailed] = useState(false);
	const [loaded, setLoaded] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [viewer, setViewer] = useState(false);
	const [viewerFailed, setViewerFailed] = useState(false);
	const [viewerAttempt, setViewerAttempt] = useState(0);
	const layout = useRef(onLayout);
	useLayoutEffect(() => { layout.current = onLayout }, [onLayout]);
	useLayoutEffect(() => {
		layout.current?.();
	}, [failed, loaded, attempt]);
	const source = media.url;
	const download = source;
	const mimetype =
		(media.mimetype ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
	const name = media.filename?.split(/[\\/]/).at(-1) || mediaName(media.kind);
	const pdf = mimetype === "application/pdf";
	const nativeImage =
		(/^(image\/(jpeg|jpg|png|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon))$/.test(
			mimetype,
		)) &&
		!/\.svgz?$/i.test(name);
	const extension = name.includes(".") ? name.split(".").at(-1) : "";
	const fileType = pdf
		? "PDF"
		: extension && /^[a-z0-9]{1,10}$/i.test(extension)
			? extension.toUpperCase()
			: mediaName(media.kind);
	const metadata = [fileType, sizeLabel(media.size_bytes)]
		.filter(Boolean)
		.join(" · ");
	const downloadLink = download && (
		<Button
			component="a"
			href={download}
			download={name}
			variant="subtle"
			size="xs"
			leftSection={<IconDownload size={14} />}
			aria-label={`Download ${name}`}
		>
			Download
		</Button>
	);
	const retry = () => {
		setFailed(false);
		setLoaded(false);
		setAttempt((value) => value + 1);
	};
	const fallback = (
		title: string,
		reason: string,
		allowRetry = false,
		allowDownload = true,
	) => (
		<div className="chat-media-unavailable" role="status">
			<IconPhoto size={24} stroke={1.5} aria-hidden />
			<div>
				<Text size="sm" fw={600}>
					{title}
				</Text>
				<Text size="xs" c="dimmed">
					{reason}
				</Text>
			</div>
			<Group gap={4} mt={4}>
				{allowRetry && source && (
					<Button
						variant="default"
						size="xs"
						leftSection={<IconRefresh size={13} />}
						onClick={retry}
					>
						Retry media
					</Button>
				)}
				{allowDownload && downloadLink}
			</Group>
		</div>
	);
	if (media.is_view_once)
		return (
			<div
				className="chat-media"
				data-testid="chat-media"
				data-media-kind={media.kind}
			>
				{fallback(
					"View-once media",
					"This attachment is only available in WhatsApp.",
					false,
					false,
				)}
			</div>
		);
	if (!source && !download)
		return (
			<div
				className="chat-media"
				data-testid="chat-media"
				data-media-kind={media.kind}
			>
				{fallback(
					"Media unavailable",
					media.unavailable_reason ||
						"This attachment is not available in the linked session.",
				)}
			</div>
		);
	if (failed || (media.unavailable_reason && attempt === 0))
		return (
			<div
				className="chat-media"
				data-testid="chat-media"
				data-media-kind={media.kind}
			>
				{fallback(
					"Media unavailable",
					failed
						? "The attachment could not be loaded. You can try again or download it."
						: media.unavailable_reason!,
					true,
				)}
			</div>
		);
	return (
		<div
			className="chat-media"
			data-testid="chat-media"
			data-media-kind={media.kind}
		>
			{(media.kind === "image" || media.kind === "sticker") &&
			source &&
			nativeImage ? (
				<>
					<button
						type="button"
						className={`chat-media-image-button${media.kind === "sticker" ? " is-sticker" : ""}`}
						aria-label={`Open ${media.kind === "sticker" ? "sticker" : "image"}${media.filename ? `: ${name}` : ""}`}
						onClick={() => {
							setViewerFailed(false);
							setViewerAttempt(0);
							setViewer(true);
						}}
					>
						<img
							key={attempt}
							src={source}
							alt={
								media.filename
									? name
									: media.kind === "sticker"
										? "WhatsApp sticker"
										: "WhatsApp photo"
							}
							loading="lazy"
							decoding="async"
							onLoad={() => setLoaded(true)}
							onError={() => setFailed(true)}
						/>
						{!loaded && (
							<span className="chat-media-loading">Loading image…</span>
						)}
					</button>
					<div className="chat-media-actions">
						<Text size="xs" c="dimmed">
							{sizeLabel(media.size_bytes)}
						</Text>
						{downloadLink}
					</div>
					<Modal
						opened={viewer}
						onClose={() => setViewer(false)}
						title="Image viewer"
						fullScreen
						radius={0}
						closeButtonProps={{ "aria-label": "Close image viewer" }}
						classNames={{
							content: "chat-media-viewer",
							header: "chat-media-viewer-header",
							body: "chat-media-viewer-body",
						}}
					>
						<div className="chat-media-viewer-toolbar">
							<Text size="sm">{name}</Text>
							{downloadLink}
						</div>
						{viewerFailed ? (
							<div className="chat-media-viewer-error">
								<Text>The full-size image could not be loaded.</Text>
								<Button
									variant="white"
									color="gray"
									mt="md"
									onClick={() => {
										setViewerFailed(false);
										setViewerAttempt((value) => value + 1);
									}}
								>
									Retry media
								</Button>
							</div>
						) : (
							<img
								key={viewerAttempt}
								className="chat-media-full-image"
								src={source}
								alt={`Full-size ${media.filename ? name : media.kind === "sticker" ? "sticker" : "photo"}`}
								onError={() => setViewerFailed(true)}
							/>
						)}
					</Modal>
				</>
			) : media.kind === "video" &&
				source &&
				(!mimetype || mimetype.startsWith("video/")) ? (
				<>
					<video
						key={attempt}
						className="chat-media-video"
						src={source}
						controls
						playsInline
						preload="none"
						aria-label={media.filename ? `Video: ${name}` : "WhatsApp video"}
						onLoadedMetadata={() => setLoaded(true)}
						onError={() => setFailed(true)}
					/>
					<div className="chat-media-actions">
						<Text size="xs" c="dimmed">
							{sizeLabel(media.size_bytes)}
						</Text>
						{downloadLink}
					</div>
				</>
			) : media.kind === "audio" &&
				source &&
				(!mimetype ||
					mimetype.startsWith("audio/") ||
					mimetype === "application/ogg") ? (
				<div className="chat-media-audio-card">
					<div className="chat-media-audio-label">
						<IconVolume size={18} aria-hidden />
						<Text size="xs" fw={600}>
							{media.filename ? name : "Audio message"}
						</Text>
					</div>
					<audio
						key={attempt}
						className="chat-media-audio"
						src={source}
						controls
						preload="none"
						aria-label={media.filename ? `Audio: ${name}` : "WhatsApp audio"}
						onLoadedMetadata={() => setLoaded(true)}
						onError={() => setFailed(true)}
					/>
					<div className="chat-media-actions">
						<Text size="xs" c="dimmed">
							{sizeLabel(media.size_bytes)}
						</Text>
						{downloadLink}
					</div>
				</div>
			) : (
				<div className="chat-media-document">
					<div className="chat-media-document-summary">
						<div className={`chat-media-file-icon${pdf ? " is-pdf" : ""}`}>
							{pdf ? (
								<IconFileTypePdf size={28} stroke={1.4} aria-hidden />
							) : (
								<IconFile size={28} stroke={1.4} aria-hidden />
							)}
						</div>
						<div className="chat-media-document-copy">
							<Text size="sm" fw={600}>
								{name}
							</Text>
							<Text size="xs" c="dimmed">
								{metadata}
							</Text>
						</div>
					</div>
					{["image", "sticker", "video", "audio"].includes(media.kind) && (
						<Text size="xs" c="dimmed" mt={7}>
							Preview is unavailable for this file. Download to open it.
						</Text>
					)}
					<Group gap={4} mt={8}>
						{pdf && source && (
							<Button
								component="a"
								href={source}
								target="_blank"
								rel="noopener noreferrer"
								variant="default"
								size="xs"
								leftSection={<IconExternalLink size={14} />}
							>
								Open PDF
							</Button>
						)}
						{downloadLink}
					</Group>
				</div>
			)}
		</div>
	);
}

// Use the existing HRMS session and only expose short-lived blob URLs to native players.
export default function ChatMedia({ media, onLayout }: {media: WhatsAppMessageMedia; onLayout?: () => void}) {
	const node = useRef<HTMLDivElement>(null)
	const [attempt, retry] = useState(0)
	const [loaded, setLoaded] = useState<{ path: string; url?: string; type?: string; error?: string }>()
	const path = media.url
	useLayoutEffect(() => {
		if (!path || !node.current || media.is_view_once || !/^\/api\/employees\/\d+\/whatsapp\/media\?/.test(path)) return
		const cancel = new AbortController()
		let url = ""
		const observer = new IntersectionObserver(entries => {
			if (!entries.some(entry => entry.isIntersecting)) return
			observer.disconnect()
			void getBlob(path, {signal: cancel.signal, loader: false, cache: "no-store"}).then(result => {
				if (cancel.signal.aborted) return
				if (!result.data) {
					setLoaded({path, error: result.error || "File unavailable."})
					return
				}
				url = URL.createObjectURL(result.data)
				setLoaded({path, url, type: result.data.type})
			})
		}, {rootMargin: "150px"})
		observer.observe(node.current)
		return () => {
			cancel.abort()
			observer.disconnect()
			if (url) URL.revokeObjectURL(url)
		}
	}, [path, attempt, media.is_view_once])
	if (media.is_view_once || !path) return <LoadedMedia media={{...media, url: undefined}} onLayout={onLayout}/>
	return <div ref={node}>
		{loaded?.path !== path ? <Text size="sm">Loading attachment…</Text> :
			loaded.error ? <><Text size="sm">{loaded.error}</Text><Button size="xs" onClick={() => {setLoaded(undefined);retry(x => x+1)}}>Retry</Button></> :
			<LoadedMedia key={loaded.url} media={{...media, url: loaded.url, mimetype: loaded.type}} onLayout={onLayout}/>}
	</div>
}
