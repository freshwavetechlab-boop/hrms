// Adapted from Frevo Business for a single employee conversation.
import { ActionIcon, Menu, Modal, Stack, Group, Text, Textarea, Alert, Radio, Button, TextInput } from "@mantine/core";
import { IconDotsVertical, IconCopy, IconMoodSmile, IconEdit, IconTrash, IconLink, IconCheck, IconPhone } from "@tabler/icons-react";
import { useRef, useState } from "react";
import "./WhatsAppWorkspaceTools.css";
type Row = Record<string, unknown>;
export type WhatsAppMessageAction = (
	threadId: string,
	message: {
		id: string;
		direction: "inbound" | "outbound";
		text: string;
		status?: string;
	},
	action: "edit" | "delete" | "react",
	args: Row,
) => Promise<void>;
export function WhatsAppMessageMenu({
	threadId,
	threadName,
	message,
	enabled,
	onAction,
}: {
	threadId: string;
	threadName: string;
	message: {
		id: string;
		direction: "inbound" | "outbound";
		text: string;
		status?: string;
		media?: unknown;
	};
	enabled: boolean;
	onAction: WhatsAppMessageAction;
}) {
	const [mode, setMode] = useState<"edit" | "delete" | "react" | "copy" | null>(
		null,
	);
	const [text, setText] = useState(message.text);
	const [target, setTarget] = useState("me");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const ids = useRef(new Map<string, string>());
	const own = message.direction === "outbound";
	const confirmed =
		!/^(wa_manual_|owner-out)/.test(message.id) &&
		![
			"queued",
			"sending",
			"unknown",
			"held",
			"draft",
			"failed",
			"deleted",
		].includes(message.status ?? "");
	const open = (value: typeof mode) => {
		setMode(value);
		setError("");
		setText(message.text);
		setTarget("me");
	};
	const perform = async (action: "edit" | "delete" | "react", args: Row) => {
		if (!enabled || !confirmed || busy) return;
		setBusy(true);
		setError("");
		const key = JSON.stringify({ action, ...args });
		let requestId = ids.current.get(key);
		if (!requestId) {
			requestId = crypto.randomUUID();
			ids.current.set(key, requestId);
		}
		try {
			await onAction(threadId, message, action, {
				...args,
				request_id: requestId,
			});
			ids.current.delete(key);
			setMode(null);
		} catch (cause) {
			setError(
				cause instanceof Error
					? cause.message
					: "WhatsApp did not confirm the message action.",
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<>
			<Menu withinPortal position="bottom-end">
				<Menu.Target>
					<ActionIcon
						type="button"
						className="wa-message-actions"
						size={24}
						variant="subtle"
						color="gray"
						aria-label="Message actions"
					>
						<IconDotsVertical size={15} />
					</ActionIcon>
				</Menu.Target>
				<Menu.Dropdown>
					<Menu.Item
						leftSection={<IconCopy size={15} />}
						disabled={!message.text}
						onClick={async () => {
							try {
								await navigator.clipboard.writeText(message.text);
							} catch {
								open("copy");
							}
						}}
					>
						Copy text
					</Menu.Item>
					<Menu.Item
						leftSection={<IconMoodSmile size={15} />}
						disabled={!enabled || !confirmed}
						onClick={() => open("react")}
					>
						React to message
					</Menu.Item>
					{own && (
						<Menu.Item
							leftSection={<IconEdit size={15} />}
							disabled={!enabled || !confirmed || !message.text}
							onClick={() => open("edit")}
						>
							Edit message
						</Menu.Item>
					)}
					<Menu.Item
						color="red"
						leftSection={<IconTrash size={15} />}
						disabled={!enabled || !confirmed}
						onClick={() => open("delete")}
					>
						Delete message
					</Menu.Item>
				</Menu.Dropdown>
			</Menu>
			<Modal
				opened={mode !== null}
				onClose={() => {
					if (!busy) setMode(null);
				}}
				title={
					mode === "edit"
						? "Edit message"
						: mode === "delete"
							? "Delete message"
							: mode === "react"
								? "React to message"
								: "Copy message text"
				}
				centered
				closeOnClickOutside={!busy}
				closeOnEscape={!busy}
				closeButtonProps={{ disabled: busy }}
			>
				<Text size="xs" c="dimmed" mb="sm">
					{threadName}
				</Text>
				{error && (
					<Alert color="yellow" mb="md">
						{error}
					</Alert>
				)}
				{mode === "edit" && (
					<Stack>
						<Textarea
							label="Edited message"
							value={text}
							onChange={(event) => setText(event.currentTarget.value)}
							maxLength={message.media ? 1024 : 4096}
							autosize
							minRows={3}
							disabled={busy}
						/>
						<Button
							loading={busy}
							disabled={
								!enabled || !confirmed || !text.trim() || text === message.text
							}
							onClick={() => void perform("edit", { text: text.trim() })}
						>
							Save message
						</Button>
					</Stack>
				)}
				{mode === "delete" && (
					<Stack>
						<Text size="sm" className="wa-tools-message-excerpt">
							{message.text || "Attachment"}
						</Text>
						<Radio.Group
							label="Delete options"
							value={target}
							onChange={setTarget}
						>
							<Stack gap="xs" mt="xs">
								<Radio value="me" label="Delete for me" disabled={busy} />
								<Radio
									value="everyone"
									label="Delete for everyone"
									disabled={busy || !own || !confirmed}
								/>
							</Stack>
						</Radio.Group>
						<Text size="xs" c="dimmed">
							{target === "me"
								? "Remove this message from your linked WhatsApp history."
								: "WhatsApp decides whether this message can still be removed for everyone."}
						</Text>
						<Button
							color="red"
							loading={busy}
							disabled={!enabled || !confirmed}
							onClick={() =>
								void perform("delete", { for_everyone: target === "everyone" })
							}
						>
							Delete message
						</Button>
					</Stack>
				)}
				{mode === "react" && (
					<Stack>
						<Group>
							{["👍", "❤️", "😂", "😮", "😢", "🙏"].map((emoji) => (
								<Button
									key={emoji}
									className="wa-tools-emoji"
									variant="default"
									aria-label={`React with ${emoji}`}
									disabled={!enabled || !confirmed || busy}
									onClick={() => void perform("react", { emoji })}
								>
									{emoji}
								</Button>
							))}
						</Group>
						<Button
							variant="subtle"
							disabled={!enabled || !confirmed || busy}
							onClick={() => void perform("react", { emoji: "" })}
						>
							Remove my reaction
						</Button>
					</Stack>
				)}
				{mode === "copy" && (
					<Stack>
						<Text size="sm" c="dimmed">
							Select and copy the message below.
						</Text>
						<Textarea
							label="Message text"
							value={message.text}
							readOnly
							autosize
							minRows={3}
							onFocus={(event) => event.currentTarget.select()}
						/>
					</Stack>
				)}
			</Modal>
		</>
	);
}

export function CallLinks({connected, create, send}: {
 connected: boolean
 create: (type: string) => Promise<string>
 send: (link: string, id: string) => Promise<void>
}) {
 const [opened, setOpened] = useState(false)
 const [callType, setCallType] = useState<"audio" | "video">("audio")
 const [callLink, setCallLink] = useState("")
 const [busy, setBusy] = useState(false)
 const [copied, setCopied] = useState(false)
 const [sent, setSent] = useState(false)
 const [error, setError] = useState("")
 const request = useRef("")
 async function run(fn: () => Promise<void>) {
   if (busy) return
   setBusy(true)
   setError("")
   try { await fn() } catch (err) {setError(err instanceof Error ? err.message : "Could not complete the call request.")} finally {setBusy(false)}
 }
 const createCallLink = () => run(async () => {
    setCallLink(await create(callType))
    request.current = crypto.randomUUID()
    setCopied(false)
    setSent(false)
 })
 const sendLink = () => run(async () => {await send(callLink,request.current);setSent(true)})
 const copyLink = () => run(async () => {await navigator.clipboard.writeText(callLink);setCopied(true)})
 return <>
   <Button size="xs" leftSection={<IconPhone size={16}/>} variant="light" disabled={!connected} onClick={() => setOpened(true)}>Call link</Button>
   <Modal opened={opened} onClose={() => {if (!busy) setOpened(false)}} title="WhatsApp call" centered>
    <Stack>
     <Text size="sm">Share a link to join a voice or video call in WhatsApp.</Text>
     {error && <Alert color="red">{error}</Alert>}
			<Radio.Group
				label="Call type"
				value={callType}
				onChange={(value) => {
		setCallType(value as "audio" | "video");
		setCallLink("");
		setCopied(false);
				}}
			>
				<Group mt="xs">
		<Radio value="audio" label="Audio" disabled={busy} />
		<Radio value="video" label="Video" disabled={busy} />
				</Group>
			</Radio.Group>
			<Button
				leftSection={<IconLink size={16} />}
				loading={busy}
				disabled={!connected}
				onClick={() => void createCallLink()}
			>
				Create call link
			</Button>
			{callLink && (
				<>
		<TextInput
			label="WhatsApp call link"
			readOnly
			value={callLink}
			onFocus={(event) => event.currentTarget.select()}
		/>
		<Group><Button disabled={!connected || sent} loading={busy} onClick={() => void sendLink()}>{sent ? "Link sent" : "Send in chat"}</Button>
			<Button
				variant="default"
				leftSection={
					copied ? <IconCheck size={15} /> : <IconCopy size={15} />
				}
				onClick={() => void copyLink()}
			>
				{copied ? "Copied" : "Copy call link"}
			</Button>
			<Button
				component="a"
				href={callLink}
				target="_blank"
				rel="noopener noreferrer"
			>
				Open in WhatsApp
			</Button>
		</Group>
				</>
			)}
    </Stack>
   </Modal>
 </>
}
