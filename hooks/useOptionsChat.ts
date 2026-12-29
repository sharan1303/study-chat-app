"use client";

import { useChat } from "@ai-sdk/react";
import {
  TextStreamChatTransport,
  type ChatOnFinishCallback,
  type UIMessage,
} from "ai";
import { useState, useRef, useMemo } from "react";
import { ModelId, getDefaultModelId } from "@/lib/models";

// Legacy message shape stored in Prisma DB / prompts.ts
export interface LegacyMessage {
  id?: string;
  role: "system" | "user" | "assistant";
  content:
    | string
    | Array<{
        type: string;
        text?: string;
        data?: string;
        mimeType?: string;
        name?: string;
      }>;
  metadata?: unknown;
}

export type InitialChatMessage = UIMessage | LegacyMessage;

export interface UseFileChatOptions {
  api?: string;
  id?: string;
  initialMessages?: InitialChatMessage[];
  body?: Record<string, any>;
  onResponse?: (response: Response) => void | Promise<void>;
  onError?: (error: Error) => void;
  onFinish?: ChatOnFinishCallback<UIMessage>;
}

// Extend the chat request options to include webSearch, model selection, and dynamic body params
interface ExtendedChatRequestOptions {
  experimental_attachments?: FileList;
  webSearch?: boolean;
  model?: ModelId;
  body?: Record<string, any>;
}

export function normalizeToUIMessage(
  message: InitialChatMessage,
  index: number
): UIMessage {
  if ("parts" in message && Array.isArray(message.parts)) {
    return {
      ...message,
      id: message.id || `msg-${index}`,
    };
  }

  const legacy = message as LegacyMessage;
  const parts: UIMessage["parts"] = [];

  if (typeof legacy.content === "string") {
    parts.push({ type: "text", text: legacy.content });
  } else if (Array.isArray(legacy.content)) {
    for (const part of legacy.content) {
      if (part.type === "text" && typeof part.text === "string") {
        parts.push({ type: "text", text: part.text });
      } else if (part.type === "file" && part.data && part.mimeType) {
        parts.push({
          type: "file",
          mediaType: part.mimeType,
          filename: part.name,
          url: `data:${part.mimeType};base64,${part.data}`,
        });
      }
    }
  }

  return {
    id: legacy.id || `msg-${index}`,
    role: legacy.role,
    parts,
    ...(legacy.metadata !== undefined ? { metadata: legacy.metadata } : {}),
  };
}

export function getMessageText(message: UIMessage): string {
  if (!Array.isArray(message.parts)) {
    const legacyContent = (message as unknown as { content?: unknown }).content;
    return typeof legacyContent === "string" ? legacyContent : "";
  }
  return message.parts
    .filter(
      (part): part is Extract<UIMessage["parts"][number], { type: "text" }> =>
        part.type === "text"
    )
    .map((part) => part.text)
    .join("");
}

export function useFileChat(options: UseFileChatOptions = {}) {
  const [input, setInput] = useState<string>("");
  const [files, setFiles] = useState<FileList | null>(null);
  const [webSearchEnabled, setWebSearchEnabled] = useState<boolean>(false);
  const [selectedModel, setSelectedModel] = useState<ModelId>(
    getDefaultModelId()
  );

  // Keep refs to the latest callbacks and body params so we avoid stale closures
  const latestBodyParams = useRef<Record<string, any>>(options.body || {});
  if (options.body !== latestBodyParams.current) {
    latestBodyParams.current = options.body || {};
  }

  const onResponseRef = useRef(options.onResponse);
  onResponseRef.current = options.onResponse;

  const onErrorRef = useRef(options.onError);
  onErrorRef.current = options.onError;

  const onFinishRef = useRef(options.onFinish);
  onFinishRef.current = options.onFinish;

  const normalizedInitialMessages = useMemo(
    () =>
      (options.initialMessages ?? []).map((msg, index) =>
        normalizeToUIMessage(msg, index)
      ),
    [options.initialMessages]
  );

  const apiEndpoint = options.api ?? "/api/chat";

  const transport = useMemo(
    () =>
      new TextStreamChatTransport<UIMessage>({
        api: apiEndpoint,
        fetch: async (url, init) => {
          const response = await fetch(url, init);
          if (response.ok && onResponseRef.current) {
            await onResponseRef.current(response);
          }
          return response;
        },
      }),
    [apiEndpoint]
  );

  const chatHelpers = useChat<UIMessage>({
    id: options.id,
    messages: normalizedInitialMessages,
    transport,
    onError: (error) => {
      onErrorRef.current?.(error);
    },
    onFinish: (event) => {
      onFinishRef.current?.(event);
    },
  });

  const isLoading =
    chatHelpers.status === "submitted" || chatHelpers.status === "streaming";

  const handleInputChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    setInput(e.target.value);
  };

  // Function to submit the form with both text and files
  const handleSubmit = (
    e: React.FormEvent<HTMLFormElement>,
    requestOptions?: ExtendedChatRequestOptions
  ) => {
    e.preventDefault();

    const trimmedInput = input.trim();
    const activeFiles =
      requestOptions?.experimental_attachments ?? files ?? undefined;
    const hasFiles = !!activeFiles && activeFiles.length > 0;

    if (!trimmedInput && !hasFiles) {
      return;
    }

    // Merge the latest body params with any dynamic ones provided in this call
    const mergedBody = {
      ...latestBodyParams.current,
      ...(requestOptions?.body || {}),
      webSearch: requestOptions?.webSearch ?? webSearchEnabled,
      model: requestOptions?.model ?? selectedModel,
    };

    if (trimmedInput) {
      void chatHelpers.sendMessage(
        {
          text: input,
          ...(hasFiles ? { files: activeFiles } : {}),
        },
        { body: mergedBody }
      );
    } else if (hasFiles && activeFiles) {
      void chatHelpers.sendMessage(
        { files: activeFiles },
        { body: mergedBody }
      );
    }

    // Clear input and files after submission
    setInput("");
    setFiles(null);
  };

  return {
    ...chatHelpers,
    input,
    setInput,
    handleInputChange,
    isLoading,
    files,
    setFiles,
    webSearchEnabled,
    setWebSearchEnabled,
    selectedModel,
    setSelectedModel,
    handleSubmit,
  };
}
