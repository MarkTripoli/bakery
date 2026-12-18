import { type FormEvent, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import {
  type WorkflowStartField,
  type WorkflowStartForm,
  WorkflowStartFormSchema,
  type WorkflowStartReceipt,
  WorkflowStartReceiptSchema,
} from "@bakery/contracts/workflow-starts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fieldDescription, FormField } from "@/components/form-field";
import {
  AuthError,
  AuthFrame,
  AuthLoading,
  AuthStack,
} from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export const HOSTED_FORM_PATH = "/forms/$workflowId/$startId/$token";

type Failure = "not_found" | "rate_limited" | "invalid" | "unavailable";

class HostedFormFailure extends Error {
  readonly reason: Failure;
  readonly fields: readonly string[];
  constructor(reason: Failure, fields: readonly string[] = []) {
    super(reason);
    this.reason = reason;
    this.fields = fields;
  }
}

async function failureOf(response: Response): Promise<HostedFormFailure> {
  if (response.status === 404) return new HostedFormFailure("not_found");
  if (response.status === 429) return new HostedFormFailure("rate_limited");
  if (response.status === 422) {
    const problem: unknown = await response.json().catch(() => null);
    const issues = typeof problem === "object" && problem !== null &&
        "issues" in problem && Array.isArray(problem.issues)
      ? problem.issues
      : [];
    return new HostedFormFailure(
      "invalid",
      issues.flatMap((issue: unknown) =>
        typeof issue === "object" && issue !== null && "path" in issue &&
          Array.isArray(issue.path) && typeof issue.path[1] === "string"
          ? [issue.path[1]]
          : []
      ),
    );
  }
  return new HostedFormFailure("unavailable");
}

function formAddress(
  params: { workflowId: string; startId: string; token: string },
): string {
  return `/v1/workflow-forms/${encodeURIComponent(params.workflowId)}/${
    encodeURIComponent(params.startId)
  }/${encodeURIComponent(params.token)}`;
}

export function HostedFormPage() {
  const params = useParams({ from: HOSTED_FORM_PATH });
  const { translate } = useI18n();
  const address = formAddress(params);
  const form = useQuery<WorkflowStartForm, HostedFormFailure>({
    queryKey: ["hostedForm", address],
    queryFn: async ({ signal }) => {
      const response = await fetch(address, { signal });
      if (!response.ok) throw await failureOf(response);
      return WorkflowStartFormSchema.parse(await response.json());
    },
    retry: false,
  });
  const [submissionId] = useState(() => crypto.randomUUID());
  const [values, setValues] = useState<
    Readonly<Record<string, string | boolean>>
  >({});
  const send = useMutation<WorkflowStartReceipt, HostedFormFailure>({
    mutationKey: ["public", "workflow-form-submit"],
    mutationFn: async () => {
      const response = await fetch(address, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ submissionId, values }),
      });
      if (!response.ok) throw await failureOf(response);
      return WorkflowStartReceiptSchema.parse(await response.json());
    },
  });

  if (form.isPending) {
    return (
      <AuthFrame>
        <AuthLoading
          data-testid="hosted-form-loading"
          title={translate("library.hostedForm.loading")}
        />
      </AuthFrame>
    );
  }
  if (form.isError) {
    const missing = form.error.reason === "not_found";
    return (
      <AuthFrame>
        <AuthError
          action={missing
            ? undefined
            : (
              <Button onClick={() => void form.refetch()} type="button">
                {translate("library.hostedForm.retry")}
              </Button>
            )}
          data-testid="hosted-form-error"
          description={translate(
            missing
              ? "library.hostedForm.notFound.body"
              : "library.hostedForm.error",
          )}
          headingLevel={1}
          title={translate(
            missing
              ? "library.hostedForm.notFound.title"
              : "library.hostedForm.errorTitle",
          )}
        />
      </AuthFrame>
    );
  }
  if (send.data !== undefined && send.data.status !== "failed") {
    return (
      <AuthFrame>
        <AuthStack data-testid="hosted-form-sent">
          <h1 className="text-center text-2xl font-semibold tracking-tight">
            {translate("library.hostedForm.sent.title")}
          </h1>
          <p className="text-center text-sm text-muted-foreground">
            {translate("library.hostedForm.sent.body")}
          </p>
        </AuthStack>
      </AuthFrame>
    );
  }
  const invalid = send.error?.reason === "invalid"
    ? new Set(send.error.fields)
    : new Set<string>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    send.mutate();
  };
  const notice = send.data?.status === "failed"
    ? "library.hostedForm.failed"
    : send.error?.reason === "invalid"
    ? "library.hostedForm.invalid"
    : send.error?.reason === "rate_limited"
    ? "library.hostedForm.rateLimited"
    : send.error?.reason === "not_found"
    ? "library.hostedForm.notFound.body"
    : send.isError
    ? "library.hostedForm.error"
    : null;
  return (
    <AuthFrame>
      <form
        className="flex flex-col gap-5"
        data-testid="hosted-form"
        noValidate
        onSubmit={submit}
      >
        <h1 className="text-center text-2xl font-semibold tracking-tight">
          {form.data.title}
        </h1>
        {notice === null ? null : (
          <Alert role="alert" variant="destructive">
            <AlertDescription>{translate(notice)}</AlertDescription>
          </Alert>
        )}
        {form.data.fields.map((field) => (
          <HostedField
            field={field}
            invalid={invalid.has(field.name)}
            key={field.name}
            onChange={(value) =>
              setValues((held) => ({ ...held, [field.name]: value }))}
            value={values[field.name]}
          />
        ))}
        <Button disabled={send.isPending} type="submit">
          {translate(
            send.isPending
              ? "library.hostedForm.sending"
              : "library.hostedForm.submit",
          )}
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          {translate("library.hostedForm.sentWith")}
        </p>
      </form>
    </AuthFrame>
  );
}

function HostedField(
  { field, invalid, value, onChange }: {
    readonly field: WorkflowStartField;
    readonly invalid: boolean;
    readonly value: string | boolean | undefined;
    readonly onChange: (value: string | boolean) => void;
  },
) {
  const { translate } = useI18n();
  const id = `hosted-field-${field.name}`;
  const error = invalid
    ? translate("library.hostedForm.fieldInvalid")
    : undefined;
  if (field.type === "yesNo") {
    return (
      <FormField
        error={error}
        htmlFor={id}
        label={field.label}
        required={field.required}
      >
        <div className="flex items-center gap-2">
          <Checkbox
            aria-describedby={fieldDescription(id, error, undefined)}
            aria-invalid={invalid || undefined}
            aria-required={field.required || undefined}
            checked={value === true}
            id={id}
            onCheckedChange={(checked) => onChange(checked === true)}
          />
          <Label className="font-normal" htmlFor={id}>
            {translate("library.hostedForm.yes")}
          </Label>
        </div>
      </FormField>
    );
  }
  const text = typeof value === "string" ? value : "";
  return (
    <FormField
      error={error}
      htmlFor={id}
      label={field.label}
      required={field.required}
    >
      {field.type === "longText"
        ? (
          <Textarea
            aria-invalid={invalid || undefined}
            id={id}
            maxLength={10_000}
            name={field.name}
            onChange={(event) => onChange(event.target.value)}
            required={field.required}
            rows={4}
            value={text}
          />
        )
        : (
          <Input
            aria-invalid={invalid || undefined}
            autoComplete={field.type === "email" ? "email" : "off"}
            id={id}
            inputMode={field.type === "number" ? "decimal" : undefined}
            maxLength={field.type === "email" ? 320 : 500}
            name={field.name}
            onChange={(event) => onChange(event.target.value)}
            required={field.required}
            type={field.type === "email" ? "email" : "text"}
            value={text}
          />
        )}
    </FormField>
  );
}
