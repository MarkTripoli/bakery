import type { ComponentProps, MutableRefObject, ReactNode, Ref } from "react";
import type { MentionField } from "../mentions/useMentionField.tsx";
import {
  ArtifactDiscussion,
  SendToAgentDialog,
} from "@/components/artifact-discussion";
import { CodeBlock } from "@/components/ui/code-block";
import { FormField } from "@/components/form-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export type ArtifactDiscussionViewProps =
  & Omit<ComponentProps<typeof ArtifactDiscussion>, "actions" | "composer">
  & {
    readonly replyAction: {
      readonly label: string;
      readonly onClick: () => void;
      readonly disabled?: boolean;
      /** True while this thread's reply composer is open; pressing closes it. */
      readonly pressed?: boolean;
    };
    readonly resolveAction?: {
      readonly label: string;
      readonly onClick: () => void;
      readonly disabled?: boolean;
    };
    readonly additionalActions?: ReactNode;
    readonly composer?: ArtifactCommentComposerModel;
  };

export function ArtifactDiscussionView(
  { replyAction, resolveAction, additionalActions, composer, ...thread }:
    ArtifactDiscussionViewProps,
) {
  return (
    <ArtifactDiscussion
      {...thread}
      actions={
        <>
          <Button
            variant="outline"
            disabled={replyAction.disabled}
            aria-pressed={replyAction.pressed}
            onClick={replyAction.onClick}
          >
            {replyAction.label}
          </Button>
          {resolveAction
            ? (
              <Button
                variant="outline"
                disabled={resolveAction.disabled}
                onClick={resolveAction.onClick}
              >
                {resolveAction.label}
              </Button>
            )
            : null}
          {additionalActions}
        </>
      }
      composer={composer
        ? <ArtifactCommentComposerView {...composer} />
        : undefined}
    />
  );
}

export type ArtifactCommentComposerModel = {
  readonly id: string;
  readonly value: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly submitLabel: string;
  readonly disabled: boolean;
  readonly posting: boolean;
  /** Why the button is off while a mention waits on someone who can give access; null otherwise. */
  readonly sendReason?: string | null;
  readonly inputRef?: Ref<HTMLTextAreaElement>;
  /** Mentions: the textarea's props, the picker above it and the chips below (design-ux #73). */
  readonly mentionField?: MentionField;
  readonly agentAction: ReactNode;
  readonly mode:
    | { readonly kind: "comment"; readonly anchor: ReactNode }
    | {
      readonly kind: "reply";
      /** Escape in the field, or pressing Reply again, leaves reply mode. */
      readonly onCancel: () => void;
    };
};

export function ArtifactCommentComposerView(
  composer: ArtifactCommentComposerModel,
) {
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        composer.onSubmit();
      }}
    >
      {composer.mentionField?.notice
        ? (
          <Alert role="alert" variant="destructive">
            <AlertDescription>{composer.mentionField.notice}</AlertDescription>
          </Alert>
        )
        : null}
      {composer.mentionField?.picker ?? null}
      <Label htmlFor={composer.id}>{composer.label}</Label>
      <Textarea
        {...(composer.mentionField?.fieldProps ?? {})}
        id={composer.id}
        ref={(node) => {
          if (typeof composer.inputRef === "function") {
            composer.inputRef(node);
          } else if (composer.inputRef) {
            (composer.inputRef as MutableRefObject<
              HTMLTextAreaElement | null
            >)
              .current = node;
          }
          if (composer.mentionField) {
            composer.mentionField.fieldProps.ref.current = node;
          }
        }}
        placeholder={composer.placeholder}
        rows={1}
        readOnly={composer.posting}
        value={composer.value}
        onChange={(event) =>
          composer.mentionField
            ? composer.mentionField.fieldProps.onChange(event)
            : composer.onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          composer.mentionField?.fieldProps.onKeyDown(event);
          if (event.defaultPrevented) return;
          if (
            event.key === "Enter" && (event.metaKey || event.ctrlKey) &&
            !composer.disabled
          ) {
            event.preventDefault();
            composer.onSubmit();
            return;
          }
          if (event.key === "Escape" && composer.mode.kind === "reply") {
            event.preventDefault();
            composer.mode.onCancel();
          }
        }}
      />
      {composer.mentionField?.row ?? null}
      {composer.mode.kind === "comment" ? composer.mode.anchor : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          aria-describedby={composer.sendReason
            ? `${composer.id}-reason`
            : undefined}
          disabled={composer.disabled}
        >
          {composer.submitLabel}
        </Button>
        {composer.agentAction}
      </div>
      {composer.sendReason
        ? (
          <p
            className="m-0 text-sm text-foreground/70"
            id={`${composer.id}-reason`}
            role="status"
          >
            {composer.sendReason}
          </p>
        )
        : null}
    </form>
  );
}

export function ArtifactAgentControlView(
  { label, disabled, onOpen, unavailable, sent, dialog }: {
    readonly label: string;
    readonly disabled: boolean;
    readonly onOpen: () => void;
    readonly unavailable?: string;
    readonly sent?: string;
    readonly dialog: ReactNode;
  },
) {
  return (
    <>
      <Button variant="outline" disabled={disabled} onClick={onOpen}>
        {label}
      </Button>
      {unavailable
        ? <p className="m-0 text-sm text-foreground/70">{unavailable}</p>
        : null}
      {sent
        ? (
          <Alert role="status">
            <AlertDescription>{sent}</AlertDescription>
          </Alert>
        )
        : null}
      {dialog}
    </>
  );
}

export type ArtifactAgentDialogViewProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly dismissLabel: string;
  readonly context: string;
  readonly submit: {
    readonly label: string;
    readonly onClick: () => void;
    readonly disabled?: boolean;
  };
  readonly cancel: { readonly label: string; readonly onClick: () => void };
  readonly message: {
    readonly id: string;
    readonly label: string;
    readonly value: string;
    readonly onChange: (value: string) => void;
  };
  readonly failure?: string;
  readonly reload?: { readonly label: string; readonly onClick: () => void };
};

export function ArtifactAgentDialogView(props: ArtifactAgentDialogViewProps) {
  return (
    <SendToAgentDialog
      title={props.title}
      description={props.description}
      open={props.open}
      onOpenChange={props.onOpenChange}
      dismissLabel={props.dismissLabel}
      actions={
        <>
          <Button variant="outline" onClick={props.cancel.onClick}>
            {props.cancel.label}
          </Button>
          <Button
            onClick={props.submit.onClick}
            disabled={props.submit.disabled}
          >
            {props.submit.label}
          </Button>
        </>
      }
    >
      <CodeBlock code={props.context} />
      <FormField htmlFor={props.message.id} label={props.message.label}>
        <Textarea
          id={props.message.id}
          value={props.message.value}
          onChange={(event) =>
            props.message.onChange(event.currentTarget.value)}
        />
      </FormField>
      {props.failure
        ? (
          <Alert variant="destructive">
            <AlertDescription>{props.failure}</AlertDescription>
          </Alert>
        )
        : null}
      {props.reload
        ? (
          <Button variant="outline" onClick={props.reload.onClick}>
            {props.reload.label}
          </Button>
        )
        : null}
    </SendToAgentDialog>
  );
}
