// Adapted from Frevo Business for a single employee conversation.
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Group,
	Menu,
	Modal,
	Text,
	Textarea,
} from "@mantine/core";
import {
	IconCheck,
	IconFile,
	IconHeadphones,
	IconMicrophone,
	IconPaperclip,
	IconPhoto,
	IconPlayerStop,
	IconSend,
	IconSticker,
	IconVideo,
	IconX,
} from "@tabler/icons-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./AttachmentComposer.css";

export type AttachmentSendOptions = {
	mode?: "file" | "document" | "sticker" | "voice";
};
type Recipient = { id: string; name: string; phone: string };
type Attachment = {
	id: string;
	requestId: string;
	file: File;
	url: string;
	kind: "image" | "video" | "audio" | "document";
	mode: "file" | "document" | "sticker" | "voice";
	caption: string;
	attemptedCaption?: string;
	status: "ready" | "sending" | "queued" | "failed";
	error?: string;
	duration?: number;
};
type Selection = {
	recipient: Recipient;
	files: Attachment[];
	selectedId: string;
};
type Props = {
	threadId: string;
	name: string;
	phone: string;
	disabled: boolean;
	onSendAttachment: (
		threadId: string,
		file: File,
		caption: string,
		requestId: string,
		options?: AttachmentSendOptions,
	) => Promise<void>;
};
const LIMIT = 50 * 1024 * 1024;
const MAX_FILES = 10;
const formatSize = (bytes: number) =>
	bytes >= 1024 * 1024
		? `${(bytes / (1024 * 1024)).toLocaleString("en-IN", { maximumFractionDigits: 1 })} MB`
		: `${Math.max(1, Math.ceil(bytes / 1024)).toLocaleString("en-IN")} KB`;
const durationText = (seconds: number) =>
	`${Math.floor(seconds / 60)
		.toString()
		.padStart(2, "0")}:${Math.floor(seconds % 60)
		.toString()
		.padStart(2, "0")}`;
const fileKind = (file: File): Attachment["kind"] => {
	const mime = file.type.toLowerCase().split(";")[0];
	if (
		/^image\/(jpeg|png|gif|webp|bmp|avif)$/.test(mime) &&
		!/\.svgz?$/i.test(file.name)
	)
		return "image";
	if (
		mime.startsWith("video/") ||
		(!mime && /\.(mp4|mov|webm|ogv)$/i.test(file.name))
	)
		return "video";
	if (
		mime.startsWith("audio/") ||
		(!mime && /\.(mp3|m4a|ogg|wav|aac|flac)$/i.test(file.name))
	)
		return "audio";
	if (!mime && /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(file.name))
		return "image";
	return "document";
};

export default function AttachmentComposer({
	threadId,
	name,
	phone,
	disabled,
	onSendAttachment,
}: Props) {
	const [selections, setSelections] = useState<Record<string, Selection>>({});
	const records = useRef<Record<string, Selection>>({});
	const [previewThread, setPreviewThread] = useState<string | null>(null);
	const [error, setError] = useState("");
	const [sendingThread, setSendingThread] = useState<string | null>(null);
	const sending = useRef<string | null>(null);
	const currentThread = useRef(threadId);
	const currentlyDisabled = useRef(disabled);
	useLayoutEffect(() => {
		currentThread.current = threadId;
		currentlyDisabled.current = disabled;
	}, [threadId, disabled]);
	const mounted = useRef(true);
	const photosInput = useRef<HTMLInputElement>(null);
	const documentsInput = useRef<HTMLInputElement>(null);
	const audioInput = useRef<HTMLInputElement>(null);
	const stickerInput = useRef<HTMLInputElement>(null);
	const pickerRecipient = useRef<Recipient>({ id: threadId, name, phone });
	const [voiceOpen, setVoiceOpen] = useState(false);
	const [voiceState, setVoiceState] = useState<
		"requesting" | "recording" | "stopping" | "error"
	>("requesting");
	const [voiceError, setVoiceError] = useState("");
	const [voiceElapsed, setVoiceElapsed] = useState(0);
	const voiceRecipient = useRef<Recipient>({ id: threadId, name, phone });
	const voiceStarted = useRef(0);
	const voiceToken = useRef(0);
	const recorder = useRef<MediaRecorder | null>(null);
	const microphone = useRef<MediaStream | null>(null);
	const discardRecording = useRef(false);
	const chunks = useRef<Blob[]>([]);
	const voiceSupported =
		typeof window !== "undefined" &&
		window.isSecureContext &&
		typeof MediaRecorder !== "undefined" &&
		!!navigator.mediaDevices?.getUserMedia;
	const selection = previewThread ? selections[previewThread] : undefined;
	const selected =
		selection?.files.find((item) => item.id === selection.selectedId) ??
		selection?.files[0];
	const pending = !!previewThread && sendingThread === previewThread;
	const remaining =
		selection?.files.filter((item) => item.status !== "queued").length ?? 0;
	const update = (id: string, change: (value: Selection) => Selection) => {
		const original = records.current[id];
		if (!original) return;
		const next = { ...records.current, [id]: change(original) };
		records.current = next;
		if (mounted.current) setSelections(next);
	};
	const stopTracks = () => {
		microphone.current?.getTracks().forEach((track) => track.stop());
		microphone.current = null;
	};
	const stopRecording = (discard: boolean) => {
		discardRecording.current = discard;
		if (discard) {
			voiceToken.current++;
			chunks.current = [];
		}
		if (recorder.current && recorder.current.state !== "inactive")
			recorder.current.stop();
		stopTracks();
		if (mounted.current) {
			setVoiceState("stopping");
			if (discard) setVoiceOpen(false);
		}
	};
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			discardRecording.current = true;
			if (recorder.current && recorder.current.state !== "inactive")
				recorder.current.stop();
			stopTracks();
			Object.values(records.current).forEach((record) =>
				record.files.forEach((item) => URL.revokeObjectURL(item.url)),
			);
		};
	}, []);
	useEffect(() => {
		if (voiceState !== "recording" || !voiceOpen) return;
		const timer = window.setInterval(
			() =>
				setVoiceElapsed(Math.floor((Date.now() - voiceStarted.current) / 1000)),
			250,
		);
		return () => window.clearInterval(timer);
	}, [voiceState, voiceOpen]);
	const appendFiles = (
		files: File[],
		mode: Attachment["mode"],
		recipient: Recipient,
		duration?: number,
	) => {
		if (!files.length || !mounted.current) return;
		const existing = records.current[recipient.id]?.files ?? [];
		setError("");
		setPreviewThread(recipient.id);
		if (existing.length + files.length > MAX_FILES) {
			setError("Choose no more than 10 files at a time.");
			if (!records.current[recipient.id]) {
				const next = {
					...records.current,
					[recipient.id]: { recipient, files: [], selectedId: "" },
				};
				records.current = next;
				setSelections(next);
			}
			return;
		}
		const accepted: Attachment[] = [];
		const rejected: string[] = [];
		for (const file of files) {
			if (!file.size) {
				rejected.push(`${file.name || "This file"} is empty.`);
				continue;
			}
			if (file.size > LIMIT) {
				rejected.push(`${file.name || "This file"} exceeds the 50 MB limit.`);
				continue;
			}
			if (
				mode === "sticker" &&
				(file.type ? file.type !== "image/webp" : !/\.webp$/i.test(file.name))
			) {
				rejected.push("Choose a WebP file for a sticker.");
				continue;
			}
			const id = crypto.randomUUID();
			accepted.push({
				id,
				requestId: id,
				file,
				url: URL.createObjectURL(file),
				kind:
					mode === "voice"
						? "audio"
						: mode === "document"
							? "document"
							: fileKind(file),
				mode,
				caption: "",
				status: "ready",
				duration,
			});
		}
		const value = {
			recipient: records.current[recipient.id]?.recipient ?? recipient,
			files: [...existing, ...accepted],
			selectedId:
				accepted[0]?.id ?? records.current[recipient.id]?.selectedId ?? "",
		};
		const next = { ...records.current, [recipient.id]: value };
		records.current = next;
		setSelections(next);
		setError(rejected.join(" "));
	};
	const choose = (input: React.RefObject<HTMLInputElement | null>) => {
		pickerRecipient.current = { id: threadId, name, phone };
		input.current?.click();
	};
	const clearPreview = () => {
		if (!previewThread || sending.current === previewThread) return;
		records.current[previewThread]?.files.forEach((item) =>
			URL.revokeObjectURL(item.url),
		);
		const next = { ...records.current };
		delete next[previewThread];
		records.current = next;
		setSelections(next);
		setPreviewThread(null);
		setError("");
	};
	const remove = (id: string) => {
		if (!previewThread || pending) return;
		const file = records.current[previewThread]?.files.find(
			(item) => item.id === id,
		);
		if (!file || file.status === "queued") return;
		URL.revokeObjectURL(file.url);
		update(previewThread, (value) => {
			const files = value.files.filter((item) => item.id !== id);
			return {
				...value,
				files,
				selectedId:
					value.selectedId === id ? (files[0]?.id ?? "") : value.selectedId,
			};
		});
	};
	const send = async () => {
		if (
			!previewThread ||
			disabled ||
			previewThread !== threadId ||
			sending.current
		)
			return;
		const id = previewThread;
		const ids =
			records.current[id]?.files
				.filter((item) => item.status !== "queued")
				.map((item) => item.id) ?? [];
		if (!ids.length) return;
		sending.current = id;
		setSendingThread(id);
		setError("");
		try {
			for (const fileId of ids) {
				if (
					!mounted.current ||
					currentThread.current !== id ||
					currentlyDisabled.current
				)
					break;
				const item = records.current[id]?.files.find(
					(file) => file.id === fileId,
				);
				if (!item || item.status === "queued") continue;
				const caption =
					item.mode === "file" || item.mode === "document"
						? item.caption.trim()
						: "";
				update(id, (value) => ({
					...value,
					selectedId: fileId,
					files: value.files.map((file) =>
						file.id === fileId
							? {
									...file,
									status: "sending",
									error: undefined,
									attemptedCaption: caption,
								}
							: file,
					),
				}));
				try {
					await onSendAttachment(id, item.file, caption, item.requestId, {
						mode: item.mode,
					});
					update(id, (value) => ({
						...value,
						files: value.files.map((file) =>
							file.id === fileId
								? { ...file, status: "queued", error: undefined }
								: file,
						),
					}));
				} catch (cause) {
					update(id, (value) => ({
						...value,
						selectedId: fileId,
						files: value.files.map((file) =>
							file.id === fileId
								? {
										...file,
										status: "failed",
										error:
											cause instanceof Error
												? cause.message
												: "Could not confirm this attachment. Retry keeps the same request.",
									}
								: file,
						),
					}));
					break;
				}
			}
		} finally {
			sending.current = null;
			if (mounted.current) setSendingThread(null);
		}
	};
	const startVoice = async () => {
		if (disabled || !voiceSupported || sending.current) return;
		const token = ++voiceToken.current;
		voiceRecipient.current = { id: threadId, name, phone };
		discardRecording.current = false;
		chunks.current = [];
		setVoiceOpen(true);
		setVoiceState("requesting");
		setVoiceError("");
		setVoiceElapsed(0);
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			if (
				!mounted.current ||
				token !== voiceToken.current ||
				currentThread.current !== voiceRecipient.current.id
			) {
				stream.getTracks().forEach((track) => track.stop());
				return;
			}
			microphone.current = stream;
			const mime = [
				"audio/webm;codecs=opus",
				"audio/webm",
				"audio/ogg;codecs=opus",
				"audio/ogg",
			].find((type) => MediaRecorder.isTypeSupported(type));
			const recording = new MediaRecorder(
				stream,
				mime ? { mimeType: mime } : undefined,
			);
			recorder.current = recording;
			const releaseRecording = () => {
				stream.getTracks().forEach((track) => track.stop());
				if (microphone.current === stream) microphone.current = null;
				if (recorder.current === recording) recorder.current = null;
			};
			recording.ondataavailable = (event) => {
				if (
					!mounted.current ||
					token !== voiceToken.current ||
					discardRecording.current
				)
					return;
				if (event.data.size) chunks.current.push(event.data);
				if (
					chunks.current.reduce((size, chunk) => size + chunk.size, 0) > LIMIT
				) {
					discardRecording.current = true;
					voiceToken.current++;
					if (recording.state !== "inactive") recording.stop();
					releaseRecording();
					chunks.current = [];
					setVoiceError(
						"The recording exceeded 50 MB. Try a shorter voice message.",
					);
					setVoiceState("error");
				}
			};
			recording.onerror = () => {
				releaseRecording();
				if (token !== voiceToken.current) return;
				discardRecording.current = true;
				chunks.current = [];
				if (mounted.current) {
					setVoiceError(
						"Voice recording stopped. You can try again or attach an audio file.",
					);
					setVoiceState("error");
				}
			};
			recording.onstop = () => {
				releaseRecording();
				if (
					!mounted.current ||
					discardRecording.current ||
					token !== voiceToken.current
				)
					return;
				const type = recording.mimeType || mime || "audio/webm";
				const blob = new Blob(chunks.current, { type });
				chunks.current = [];
				if (!blob.size) {
					setVoiceError("No audio was recorded. Please try again.");
					setVoiceState("error");
					return;
				}
				const file = new File(
					[blob],
					`voice-note.${type.includes("ogg") ? "ogg" : "webm"}`,
					{ type },
				);
				setVoiceOpen(false);
				appendFiles(
					[file],
					"voice",
					voiceRecipient.current,
					Math.max(1, Math.round((Date.now() - voiceStarted.current) / 1000)),
				);
			};
			voiceStarted.current = Date.now();
			recording.start(1000);
			setVoiceState("recording");
		} catch (cause) {
			stopTracks();
			if (mounted.current && token === voiceToken.current) {
				setVoiceError(
					cause instanceof DOMException && cause.name === "NotAllowedError"
						? "Microphone access was not allowed. You can attach an audio file instead."
						: "The microphone could not be opened. You can attach an audio file instead.",
				);
				setVoiceState("error");
			}
		}
	};
	const currentCount = selections[threadId]?.files.length ?? 0;
	return (
		<div className="attachment-composer-entry">
			<Menu position="top-start" withinPortal>
				<Menu.Target>
					<ActionIcon
						type="button"
						variant="subtle"
						color="gray"
						size={40}
						aria-label="Attach files"
						title="Attach files"
						disabled={disabled || !!sendingThread}
					>
						<IconPaperclip size={23} />
					</ActionIcon>
				</Menu.Target>
				<Menu.Dropdown>
					{currentCount > 0 && (
						<Menu.Item
							leftSection={<IconPaperclip size={17} />}
							onClick={() => {
								setError("");
								setPreviewThread(threadId);
							}}
						>
							Review {currentCount} attachments
						</Menu.Item>
					)}
					<Menu.Item
						leftSection={<IconPhoto size={17} />}
						onClick={() => choose(photosInput)}
					>
						Photos and videos
					</Menu.Item>
					<Menu.Item
						leftSection={<IconFile size={17} />}
						onClick={() => choose(documentsInput)}
					>
						Document
					</Menu.Item>
					<Menu.Item
						leftSection={<IconHeadphones size={17} />}
						onClick={() => choose(audioInput)}
					>
						Audio file
					</Menu.Item>
					<Menu.Item
						leftSection={<IconSticker size={17} />}
						onClick={() => choose(stickerInput)}
					>
						Sticker (WebP)
					</Menu.Item>
				</Menu.Dropdown>
			</Menu>
			{currentCount > 0 && (
				<span
					className="attachment-composer-count"
					aria-label={`${currentCount} selected attachments`}
				>
					{currentCount}
				</span>
			)}
			<ActionIcon
				type="button"
				variant="subtle"
				color="gray"
				size={40}
				aria-label="Record voice message"
				title={
					voiceSupported
						? "Record voice message"
						: "Voice recording is not available in this browser"
				}
				disabled={disabled || !voiceSupported || !!sendingThread}
				onClick={() => void startVoice()}
			>
				<IconMicrophone size={22} />
			</ActionIcon>
			<input
				ref={photosInput}
				type="file"
				multiple
				accept="image/*,video/*"
				hidden
				aria-label="Choose photos and videos"
				onChange={(event) => {
					appendFiles(
						Array.from(event.currentTarget.files ?? []),
						"file",
						pickerRecipient.current,
					);
					event.currentTarget.value = "";
				}}
			/>
			<input
				ref={documentsInput}
				type="file"
				multiple
				hidden
				aria-label="Choose documents"
				onChange={(event) => {
					appendFiles(
						Array.from(event.currentTarget.files ?? []),
						"document",
						pickerRecipient.current,
					);
					event.currentTarget.value = "";
				}}
			/>
			<input
				ref={audioInput}
				type="file"
				multiple
				accept="audio/*"
				hidden
				aria-label="Choose audio files"
				onChange={(event) => {
					appendFiles(
						Array.from(event.currentTarget.files ?? []),
						"file",
						pickerRecipient.current,
					);
					event.currentTarget.value = "";
				}}
			/>
			<input
				ref={stickerInput}
				type="file"
				multiple
				accept="image/webp,.webp"
				hidden
				aria-label="Choose WebP stickers"
				onChange={(event) => {
					appendFiles(
						Array.from(event.currentTarget.files ?? []),
						"sticker",
						pickerRecipient.current,
					);
					event.currentTarget.value = "";
				}}
			/>
			<Modal
				opened={!!previewThread}
				onClose={clearPreview}
				title="Send attachments"
				size="min(960px, 96vw)"
				centered
				closeOnClickOutside={!pending}
				closeOnEscape={!pending}
				closeButtonProps={{
					"aria-label": "Close attachment preview",
					disabled: pending,
				}}
				classNames={{
					content: "attachment-preview-modal",
					body: "attachment-preview-body",
					header: "attachment-preview-header",
				}}
			>
				<div className="attachment-preview-recipient">
					<Text size="xs" c="dimmed">
						To
					</Text>
					<Text fw={600} size="sm">
						{selection?.recipient.name || selection?.recipient.phone}
						{selection?.recipient.phone &&
						selection.recipient.name !== selection.recipient.phone
							? ` · ${selection.recipient.phone}`
							: ""}
					</Text>
				</div>
				{error && (
					<Alert color="yellow" mb="sm">
						{error}
					</Alert>
				)}
				<div className="attachment-preview-stage">
					{selected ? (
						<>
							{selected.kind === "image" ? (
								<img
									className={`attachment-preview-image${selected.mode === "sticker" ? " is-sticker" : ""}`}
									src={selected.url}
									alt={`Attachment preview: ${selected.file.name}`}
								/>
							) : selected.kind === "video" ? (
								<video
									className="attachment-preview-video"
									src={selected.url}
									controls
									preload="metadata"
									aria-label={`Attachment video preview: ${selected.file.name}`}
								/>
							) : selected.kind === "audio" ? (
								<div className="attachment-preview-audio">
									<IconHeadphones size={44} stroke={1.3} />
									<Text fw={600}>
										{selected.mode === "voice"
											? "Voice message"
											: selected.file.name}
									</Text>
									<audio
										src={selected.url}
										controls
										preload="metadata"
										aria-label={`Attachment audio preview: ${selected.file.name}`}
									/>
									{selected.duration && (
										<Text size="xs" c="dimmed">
											{durationText(selected.duration)}
										</Text>
									)}
								</div>
							) : (
								<div className="attachment-preview-document">
									<IconFile size={58} stroke={1.2} />
									<Text fw={600}>{selected.file.name}</Text>
									<Text size="sm" c="dimmed">
										{formatSize(selected.file.size)}
									</Text>
								</div>
							)}
						</>
					) : (
						<Text c="dimmed">Choose files to preview them here.</Text>
					)}
				</div>
				{selected && (
					<div className="attachment-preview-file-heading">
						<Text size="xs" c="dimmed">
							{selected.file.name} · {formatSize(selected.file.size)}
						</Text>
						<Badge
							color={
								selected.status === "queued"
									? "teal"
									: selected.status === "failed"
										? "orange"
										: "gray"
							}
						>
							{selected.status === "ready" ? "Ready to send" : selected.status}
						</Badge>
					</div>
				)}
				{selected?.error && (
					<Alert color="yellow" mt="sm" title="Attachment not confirmed">
						{selected.error}
					</Alert>
				)}
				{selected &&
					(selected.mode === "file" || selected.mode === "document") && (
						<Textarea
							mt="sm"
							aria-label="Attachment caption"
							placeholder="Add a caption"
							maxLength={1024}
							autosize
							minRows={1}
							maxRows={3}
							value={selected.caption}
							disabled={pending || selected.status === "queued"}
							onChange={(event) => {
								const caption = event.currentTarget.value;
								update(previewThread!, (value) => ({
									...value,
									files: value.files.map((item) =>
										item.id === selected.id
											? {
													...item,
													caption,
													error: undefined,
													status:
														item.status === "failed" ? "ready" : item.status,
													requestId:
														item.attemptedCaption !== undefined &&
														item.attemptedCaption !== caption.trim()
															? crypto.randomUUID()
															: item.requestId,
												}
											: item,
									),
								}));
							}}
						/>
					)}
				<div
					className="attachment-preview-strip"
					role="list"
					aria-label="Selected attachments"
				>
					{selection?.files.map((item) => (
						<div
							role="listitem"
							key={item.id}
							className="attachment-preview-thumb-wrap"
						>
							<button
								type="button"
								className={`attachment-preview-thumb${selected?.id === item.id ? " is-selected" : ""}`}
								aria-label={`Preview ${item.file.name}`}
								aria-pressed={selected?.id === item.id}
								disabled={pending}
								onClick={() =>
									update(previewThread!, (value) => ({
										...value,
										selectedId: item.id,
									}))
								}
							>
								{item.kind === "image" ? (
									<img src={item.url} alt="" />
								) : item.kind === "video" ? (
									<IconVideo size={23} />
								) : item.kind === "audio" ? (
									<IconHeadphones size={23} />
								) : (
									<IconFile size={23} />
								)}
								{item.status === "queued" && (
									<span
										className="attachment-preview-queued"
										aria-label="Queued"
									>
										<IconCheck size={15} />
									</span>
								)}
							</button>
							{item.status !== "queued" && (
								<ActionIcon
									className="attachment-preview-remove"
									aria-label={`Remove ${item.file.name}`}
									variant="filled"
									color="gray"
									size={18}
									disabled={pending}
									onClick={() => remove(item.id)}
								>
									<IconX size={12} />
								</ActionIcon>
							)}
						</div>
					))}
				</div>
				<div className="attachment-preview-footer">
					<Text size="xs" c="dimmed">
						{selection?.files.length ?? 0}/{MAX_FILES} files · 50 MB per file
						{selection?.files.some((item) => item.status === "queued")
							? " · Queued files stay in the chat"
							: ""}
					</Text>
					<Group gap="xs">
						<Button variant="default" disabled={pending} onClick={clearPreview}>
							{remaining ? "Cancel" : "Done"}
						</Button>
						<Button
							aria-label="Send attachments"
							leftSection={<IconSend size={16} />}
							disabled={
								!remaining || disabled || previewThread !== threadId || pending
							}
							loading={pending}
							onClick={() => void send()}
						>
							{selection?.files.some((item) => item.status === "failed")
								? "Retry remaining"
								: `Send ${remaining || ""} ${remaining === 1 ? "file" : "files"}`}
						</Button>
					</Group>
				</div>
			</Modal>
			<Modal
				opened={voiceOpen}
				onClose={() => stopRecording(true)}
				title="Record voice message"
				centered
				size="sm"
				closeButtonProps={{ "aria-label": "Cancel voice recording" }}
			>
				<Text size="xs" c="dimmed">
					To {name || phone}
				</Text>
				{voiceError ? (
					<Alert color="yellow" mt="md">
						{voiceError}
					</Alert>
				) : (
					<div className="attachment-voice-recording">
						<IconMicrophone size={45} stroke={1.4} />
						<Text fw={600}>
							{voiceState === "requesting"
								? "Waiting for microphone access…"
								: voiceState === "stopping"
									? "Preparing your preview…"
									: "Recording"}
						</Text>
						{voiceState === "recording" && (
							<Text
								className="attachment-voice-time"
								aria-label="Recording duration"
							>
								{durationText(voiceElapsed)}
							</Text>
						)}
					</div>
				)}
				<Text size="xs" c="dimmed" mt="sm">
					Stop to preview your voice message before sending.
				</Text>
				<Group justify="flex-end" mt="lg">
					<Button variant="default" onClick={() => stopRecording(true)}>
						Cancel recording
					</Button>
					{voiceState === "recording" && (
						<Button
							color="red"
							leftSection={<IconPlayerStop size={16} />}
							onClick={() => stopRecording(false)}
						>
							Stop recording
						</Button>
					)}
				</Group>
			</Modal>
		</div>
	);
}
