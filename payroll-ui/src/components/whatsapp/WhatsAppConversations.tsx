// Adapted from Frevo Business for a single employee conversation.
import {
	Alert,
	Button,
	Paper,
	Text,
	Textarea,
} from "@mantine/core";
import {
	IconArrowDown,
	IconCheck,
	IconChecks,
	IconMessageCircle,
	IconRefresh,
	IconSend,
} from "@tabler/icons-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import "./WhatsAppConversations.css";
import ChatMedia, { type WhatsAppMessageMedia } from "./ChatMedia";
import AttachmentComposer, {
	type AttachmentSendOptions,
} from "./AttachmentComposer";
import {
	WhatsAppMessageMenu,
	type WhatsAppMessageAction,
} from "./WhatsAppWorkspaceTools";

export type WhatsAppConversationMessage = {
	id: string;
	direction: "inbound" | "outbound";
	text: string;
	occurred_at?: string;
	status?: string;
	media?: WhatsAppMessageMedia;
};
export type WhatsAppConversationThread = {
	id: string;
	name: string;
	phone: string;
	status?: string;
	messages: WhatsAppConversationMessage[];
	is_live?: boolean;
	can_send?: boolean;
	is_group?: boolean;
	unread_count?: number;
	last_message?: string;
	last_activity_at?: string;
	has_more?: boolean;
};
type Props = {
	threads: WhatsAppConversationThread[];
	actions?: React.ReactNode;
	connected: boolean;
	refreshing: boolean;
	onRefresh: () => void;
	onLoadOlder?: (threadId: string) => void | Promise<void>;
	onSend?: (threadId: string, text: string, requestId: string) => Promise<void>;
	onSendAttachment?: (
		threadId: string,
		file: File,
		caption: string,
		requestId: string,
		options?: AttachmentSendOptions,
	) => Promise<void>;
	loadingThreadId?: string | null;
	onMessageAction?: WhatsAppMessageAction;
};
type Draft = {
	text: string;
	requestId?: string;
	submittedText?: string;
	error?: string;
	pending?: boolean;
};

const validDate = (value?: string) => {
	const date = value ? new Date(value) : null;
	return date && Number.isFinite(date.getTime()) ? date : null;
};
const stamp = (value?: string) => validDate(value)?.getTime() ?? 0;
const time = (value?: string) =>
	validDate(value)?.toLocaleTimeString("en-IN", {
		hour: "2-digit",
		minute: "2-digit",
		timeZone: "Asia/Kolkata",
	}) ?? "Time not recorded";
const day = (value?: string) =>
	validDate(value)?.toLocaleDateString("en-IN", {
		day: "numeric",
		month: "long",
		year: "numeric",
		timeZone: "Asia/Kolkata",
	}) ?? "Date not recorded";
const fullTime = (value?: string) =>
	validDate(value)?.toLocaleString("en-IN", {
		dateStyle: "medium",
		timeStyle: "short",
		timeZone: "Asia/Kolkata",
	}) ?? "Time not recorded";
const statusText = (status?: string) =>
	({
		accepted: "Accepted",
		sent: "Sent",
		delivered: "Delivered",
		read: "Read",
		replied: "Reply received",
		sending: "Sending",
		queued: "Queued",
		unknown: "Delivery unconfirmed",
		failed: "Failed",
		held: "On hold",
	})[status ?? ""] ?? status;
export default function WhatsAppConversations({
	threads,
	actions,
	connected,
	refreshing,
	onRefresh,
	onLoadOlder,
	onSend,
	onSendAttachment,
	loadingThreadId,
	onMessageAction,
}: Props) {
	const selected = threads[0];
	const [newMessages, setNewMessages] = useState(false);
	const [drafts, setDrafts] = useState<Record<string, Draft>>({});
	const draftRecords = useRef<Record<string, Draft>>({});
	const [historyError, setHistoryError] = useState("");
	const historyAnchor = useRef<{
		thread: string;
		height: number;
		top: number;
		first: string;
	} | null>(null);
	const timeline = useRef<HTMLDivElement>(null);
	const nearBottom = useRef(true);
	const previous = useRef({ thread: "", lastMessage: "" });
	const messages = useMemo(
		() =>
			[...(selected?.messages ?? [])].sort(
				(a, b) => stamp(a.occurred_at) - stamp(b.occurred_at),
			),
		[selected],
	);
	const lastMessage = messages.at(-1)?.id ?? "";
	const firstMessage = messages[0]?.id ?? "";
	const draft = selected ? (drafts[selected.id] ?? { text: "" }) : { text: "" };
	const canSend = !!(
		connected &&
		selected?.is_live &&
		selected.can_send !== false &&
		onSend
	);
	useLayoutEffect(() => {
		const element = timeline.current;
		if (!element) return;
		const anchor = historyAnchor.current;
		if (
			anchor?.thread === selected?.id &&
			anchor.first !== firstMessage &&
			element.scrollHeight > anchor.height
		) {
			element.scrollTop = anchor.top + element.scrollHeight - anchor.height;
			historyAnchor.current = null;
			return;
		}
		const changedThread = previous.current.thread !== selected?.id;
		const addedMessage = previous.current.lastMessage !== lastMessage;
		if (
			changedThread ||
			(addedMessage && nearBottom.current)
		) {
			element.scrollTop = element.scrollHeight;
			nearBottom.current = true;
			setNewMessages(false);
		} else if (addedMessage) setNewMessages(true);
		previous.current = {
			thread: selected?.id ?? "",
			lastMessage,
		};
	}, [selected?.id, lastMessage, firstMessage, messages.length]);
	const updateDraft = (id: string, change: (current: Draft) => Draft) => {
		const next = {
			...draftRecords.current,
			[id]: change(draftRecords.current[id] ?? { text: "" }),
		};
		draftRecords.current = next;
		setDrafts(next);
	};
	const sendMessage = async () => {
		if (!selected || !canSend || !onSend) return;
		const current = draftRecords.current[selected.id] ?? { text: "" };
		const text = current.text.trim();
		if (!text || text.length > 4096 || current.pending) return;
		const id = selected.id;
		const requestId =
			current.requestId && current.submittedText === text
				? current.requestId
				: crypto.randomUUID();
		updateDraft(id, (value) => ({
			...value,
			requestId,
			submittedText: text,
			error: undefined,
			pending: true,
		}));
		nearBottom.current = true;
		try {
			await onSend(id, text, requestId);
			updateDraft(id, (value) =>
				value.requestId === requestId ? { text: "" } : value,
			);
		} catch (cause) {
			updateDraft(id, (value) => ({
				...value,
				pending: false,
				error:
					cause instanceof Error
						? cause.message
						: "Could not confirm this message. Your draft is kept.",
			}));
		}
	};
	const loadOlder = async () => {
		if (!selected || !onLoadOlder) return;
		if (timeline.current)
			historyAnchor.current = {
				thread: selected.id,
				height: timeline.current.scrollHeight,
				top: timeline.current.scrollTop,
				first: firstMessage,
			};
		setHistoryError("");
		try {
			await onLoadOlder(selected.id);
		} catch (cause) {
			historyAnchor.current = null;
			setHistoryError(
				cause instanceof Error
					? cause.message
					: "Could not load older messages.",
			);
		}
	};
	const jumpToLatest = () => {
		if (timeline.current)
			timeline.current.scrollTop = timeline.current.scrollHeight;
		nearBottom.current = true;
		setNewMessages(false);
	};
	return (
		<Paper
			className="wa-conversations"
			p={0}
			data-testid="whatsapp-conversations"
		>
				<div className="wa-conversations-workspace is-detail-open">
				<section
					className="wa-conversations-thread"
					aria-label="Selected WhatsApp conversation"
				>
					{selected ? (
						<>
							<div className="wa-conversations-thread-heading">
								<div className="wa-conversations-thread-person">
									<Text fw={600} size="sm">
										{selected.name || selected.phone}
									</Text>
									<Text size="xs" c="dimmed">
										{selected.is_group ? "Group chat" : selected.phone}
									</Text>
								</div>
								<Text size="xs" c="dimmed">
									{messages.length}{" "}
									{messages.length === 1 ? "message" : "messages"}
								</Text>
								{actions}
								<Button size="xs" variant="subtle" aria-label="Refresh conversation" onClick={onRefresh} loading={refreshing}><IconRefresh size={17} /></Button>
							</div>
							<div
								className="wa-conversations-timeline-wrap"
								data-testid="whatsapp-chat-background"
							>
								<div
									ref={timeline}
									className="wa-conversations-timeline"
									role="log"
									tabIndex={0}
									aria-label={`Messages with ${selected.name || selected.phone}`}
									aria-live="polite"
									aria-relevant="additions text"
									onScroll={() => {
										const element = timeline.current;
										if (!element) return;
										nearBottom.current =
											element.scrollHeight -
												element.clientHeight -
												element.scrollTop <
											80;
										if (nearBottom.current) setNewMessages(false);
									}}
								>
									{selected.has_more && onLoadOlder && (
										<div className="wa-conversations-load-older">
											<Button
												variant="default"
												size="xs"
												loading={loadingThreadId === selected.id}
												onClick={() => void loadOlder()}
											>
												Load older messages
											</Button>
										</div>
									)}
									{historyError && (
										<Alert color="yellow" my="sm">
											{historyError}
										</Alert>
									)}
									{messages.map((message, index) => (
										<div key={message.id}>
											{(index === 0 ||
												day(messages[index - 1]?.occurred_at) !==
													day(message.occurred_at)) && (
												<div className="wa-conversations-day">
													<span>{day(message.occurred_at)}</span>
												</div>
											)}
											<article
												className={`wa-conversations-message is-${message.direction}`}
												aria-label={`Message from ${message.direction === "outbound" ? "You" : selected.name || selected.phone}`}
												data-message-id={message.id}
												data-direction={message.direction}
											>
												{onMessageAction && (
													<WhatsAppMessageMenu
														threadId={selected.id}
														threadName={selected.name || selected.phone}
														message={message}
														enabled={connected && !!selected.is_live}
														onAction={onMessageAction}
													/>
												)}
												<span className="wa-conversations-message-sender">
													{message.direction === "outbound"
														? "You"
														: selected.name || selected.phone}
												</span>
												{message.media && (
													<ChatMedia
														media={message.media}
														onLayout={() => {
															const element = timeline.current;
															if (element && nearBottom.current)
																element.scrollTop = element.scrollHeight;
														}}
													/>
												)}
												{message.text &&
													(!message.media ||
														!/^\[(?:image|photo|video|audio|voice|document|sticker|media|file)\]$/i.test(
															message.text.trim(),
														)) && (
														<div className="wa-conversations-message-text">
															{message.text}
														</div>
													)}
												<div className="wa-conversations-message-meta">
													<time
														dateTime={validDate(
															message.occurred_at,
														)?.toISOString()}
														title={`${fullTime(message.occurred_at)} IST`}
													>
														{time(message.occurred_at)}
													</time>
													{message.direction === "outbound" &&
														message.status && (
															<span
																className={`wa-conversations-receipt is-${message.status}`}
															>
																{["read", "delivered"].includes(
																	message.status,
																) ? (
																	<IconChecks size={14} aria-hidden />
																) : ["accepted", "sent"].includes(
																		message.status,
																	) ? (
																	<IconCheck size={14} aria-hidden />
																) : null}
																{statusText(message.status)}
															</span>
														)}
												</div>
											</article>
										</div>
									))}
									{!messages.length && (
										<div className="wa-conversations-empty">
											<IconMessageCircle size={36} stroke={1.4} />
											<Text fw={600}>
												{loadingThreadId === selected.id
													? "Loading conversation…"
													: "No messages recorded yet"}
											</Text>
										</div>
									)}
								</div>
								{newMessages && (
									<Button
										className="wa-conversations-jump"
										size="xs"
										leftSection={<IconArrowDown size={15} />}
										onClick={jumpToLatest}
									>
										Jump to latest
									</Button>
								)}
							</div>
							{(onSend || onSendAttachment) && (
								<div className="wa-conversations-composer-area">
									{draft.error && (
										<Alert color="yellow" title="Message not confirmed" mb="xs">
											<Text size="xs">{draft.error}</Text>
											<Button
												variant="subtle"
												size="xs"
												mt={5}
												onClick={() => void sendMessage()}
												disabled={!canSend || !!draft.pending}
											>
												Retry message
											</Button>
										</Alert>
									)}
									<form
										className="wa-conversations-composer"
										onSubmit={(event) => {
											event.preventDefault();
											void sendMessage();
										}}
									>
										{onSendAttachment && (
											<AttachmentComposer key={selected.id}
												threadId={selected.id}
												name={selected.name || selected.phone}
												phone={selected.phone}
												disabled={
													!connected ||
													!selected.is_live ||
													selected.can_send === false ||
													!!draft.pending
												}
												onSendAttachment={onSendAttachment}
											/>
										)}
										<Textarea
											className="wa-conversations-composer-input"
											aria-label={`Message to ${selected.name || selected.phone}`}
											placeholder={
												!connected
													? "Reconnect WhatsApp to send a message"
													: !canSend
														? "This saved conversation is read only"
														: "Type a message"
											}
											value={draft.text}
											autosize
											minRows={1}
											maxRows={4}
											maxLength={4096}
											disabled={!canSend || !!draft.pending}
											onChange={(event) => {
												const text = event.currentTarget.value;
												updateDraft(selected.id, (current) => ({
													text,
													...(current.submittedText === text.trim()
														? {
																requestId: current.requestId,
																submittedText: current.submittedText,
															}
														: {}),
												}));
											}}
											onKeyDown={(event) => {
												if (
													event.key === "Enter" &&
													!event.shiftKey &&
													!event.nativeEvent.isComposing
												) {
													event.preventDefault();
													void sendMessage();
												}
											}}
										/>
										<Button
											type="submit"
											className="wa-conversations-send"
											aria-label="Send message"
											title="Send message"
											loading={!!draft.pending}
											disabled={
												!canSend || !draft.text.trim() || !!draft.pending
											}
											leftSection={<IconSend size={18} />}
										>
											Send
										</Button>
									</form>
									<div className="wa-conversations-compose-note">
										{!connected
											? "Reconnect the linked account to send messages."
											: !canSend
												? "Choose a chat from your linked WhatsApp account to send a message."
												: "Enter to send · Shift + Enter for a new line"}
										{draft.text.length > 3500
											? ` · ${draft.text.length}/4096`
											: ""}
									</div>
								</div>
							)}
							<div className="wa-conversations-footnote">
								{connected
									? "History updates automatically"
									: "Showing saved conversation history"}{" "}
								· Times in IST
							</div>
						</>
					) : (
						<div className="wa-conversations-empty">
							<IconMessageCircle size={42} stroke={1.3} />
							<Text fw={600}>
								{threads.length
									? "Choose a conversation"
									: "No conversations yet"}
							</Text>
							<Text size="sm" c="dimmed">
								{threads.length
									? "Select a contact to read the complete recorded conversation."
									: onSend
										? "Your linked WhatsApp chats will appear here."
										: "Your first message and its replies will appear here."}
							</Text>
						</div>
					)}
				</section>
			</div>
		</Paper>
	);
}
