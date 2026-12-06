/**
 * A local stand-in for the Identity and Access Management (IAM) query API, for the four actions
 * `services/iam.ts` still calls: `ListAccessKeys`, `DeleteAccessKey`, `DeleteUserPolicy` and
 * `DeleteUser`. It answers with IAM's XML, keeps the users it was told about (so a deleted key or
 * user answers `NoSuchEntity` afterwards, as IAM does), and can be told per action to refuse
 * (`fail`, a 403 `AccessDenied`), to close the connection without answering (`drop`) or to answer
 * with a body that is not an IAM document (`plain`, `json`), and to refuse the deletion of one named
 * access key (`failKey`).
 *
 * Every error body carries {@link IAM_STANDIN_MARKER} in its message: a stand-in for anything
 * sensitive a response body might hold. A test asserts the marker reaches no stored column, no
 * response and no log, which holds only while NEMAR keeps an error's code and drops its body.
 *
 * It is a raw TCP listener on 127.0.0.1 and not `Bun.serve`, because closing a connection without
 * a response is one of the things it has to do. It decides nothing about NEMAR: the code under test
 * is the real `revokeUserIamAccess`, pointed here through the `NEMAR_IAM_API_URL` override.
 *
 * `start()` installs the override and `stop()` removes it; a test that forgets `stop()` leaves the
 * override pointing at a closed port, which fails closed (no request can reach AWS).
 */

export type IamAction = "ListAccessKeys" | "DeleteAccessKey" | "DeleteUserPolicy" | "DeleteUser";
/**
 * `fail`: IAM's own 403 error document. `drop`: the connection closes with no answer. `plain` and
 * `json`: a 403 whose body is not an IAM document at all, as something between here and IAM answers
 * (a 4xx, because the signing client retries a 5xx with a backoff a test should not wait for).
 */
export type IamFault = "fail" | "drop" | "plain" | "json";

/** Planted in every error body; must never leave the IAM client's caller. */
export const IAM_STANDIN_MARKER = "STANDIN-BODY-MARKER-5f1c9a";

export interface IamRequest {
  action: string;
  userName: string | null;
  accessKeyId: string | null;
}

export interface IamStandin {
  url: string;
  /** Every request received, in order, including the ones that were refused or dropped. */
  requests: IamRequest[];
  /** Declare an IAM user and its access key ids. */
  addUser(userName: string, accessKeyIds: string[]): void;
  /** True while the user has not been deleted. */
  hasUser(userName: string): boolean;
  /** The access key ids the user still holds. */
  keysOf(userName: string): string[];
  /** Make every later call of `action` refuse or drop, until `clearFaults()`. */
  setFault(action: IamAction, fault: IamFault): void;
  /** Refuse every later `DeleteAccessKey` of this one key id, until `clearFaults()`. */
  failKey(accessKeyId: string): void;
  clearFaults(): void;
  stop(): void;
}

const XMLNS = "https://iam.amazonaws.com/doc/2010-05-08/";
const REQUEST_ID = "00000000-0000-4000-8000-000000000000";

function ok(action: string, result = ""): { status: number; body: string } {
  return {
    status: 200,
    body: `<${action}Response xmlns="${XMLNS}">${result}<ResponseMetadata><RequestId>${REQUEST_ID}</RequestId></ResponseMetadata></${action}Response>`,
  };
}

function error(status: number, code: string, message: string): { status: number; body: string } {
  return {
    status,
    body: `<ErrorResponse xmlns="${XMLNS}"><Error><Type>Sender</Type><Code>${code}</Code><Message>${message} ${IAM_STANDIN_MARKER}</Message></Error><RequestId>${REQUEST_ID}</RequestId></ErrorResponse>`,
  };
}

export function startIamStandin(): IamStandin {
  const users = new Map<string, Set<string>>();
  const faults = new Map<string, IamFault>();
  const failedKeys = new Set<string>();
  const requests: IamRequest[] = [];

  function answer(req: IamRequest): { status: number; body: string } {
    const { action, userName, accessKeyId } = req;
    if (faults.get(action) === "fail") {
      return error(403, "AccessDenied", `stand-in refuses ${action}`);
    }
    if (faults.get(action) === "plain") {
      return {
        status: 403,
        body: `Forbidden by a proxy while calling ${action} ${IAM_STANDIN_MARKER}`,
      };
    }
    if (faults.get(action) === "json") {
      return {
        status: 403,
        body: JSON.stringify({ error: "forbidden_by_proxy", action, trace: IAM_STANDIN_MARKER }),
      };
    }
    if (action === "DeleteAccessKey" && accessKeyId !== null && failedKeys.has(accessKeyId)) {
      return error(403, "AccessDenied", `stand-in refuses to delete ${accessKeyId}`);
    }
    const keys = userName === null ? undefined : users.get(userName);
    if (keys === undefined) {
      return error(404, "NoSuchEntity", `The user with name ${userName} cannot be found.`);
    }
    switch (action) {
      case "ListAccessKeys": {
        const members = [...keys]
          .map(
            (k) =>
              `<member><UserName>${userName}</UserName><AccessKeyId>${k}</AccessKeyId><Status>Active</Status></member>`,
          )
          .join("");
        return ok(
          action,
          `<ListAccessKeysResult><AccessKeyMetadata>${members}</AccessKeyMetadata><IsTruncated>false</IsTruncated></ListAccessKeysResult>`,
        );
      }
      case "DeleteAccessKey":
        if (accessKeyId === null || !keys.delete(accessKeyId)) {
          return error(
            404,
            "NoSuchEntity",
            `The Access Key with id ${accessKeyId} cannot be found.`,
          );
        }
        return ok(action);
      case "DeleteUserPolicy":
        return ok(action);
      case "DeleteUser":
        if (keys.size > 0) {
          return error(
            409,
            "DeleteConflict",
            "Cannot delete entity, must delete access keys first.",
          );
        }
        users.delete(userName as string);
        return ok(action);
      default:
        return error(400, "InvalidAction", `stand-in does not answer ${action}`);
    }
  }

  const listener = Bun.listen<{ buffer: string }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { buffer: "" };
      },
      data(socket, chunk) {
        socket.data.buffer += chunk.toString("latin1");
        if (!socket.data.buffer.includes("\r\n\r\n")) return;
        const target = socket.data.buffer.split("\r\n", 1)[0]?.split(" ")[1] ?? "/";
        const params = new URL(target, "http://127.0.0.1").searchParams;
        const req: IamRequest = {
          action: params.get("Action") ?? "",
          userName: params.get("UserName"),
          accessKeyId: params.get("AccessKeyId"),
        };
        requests.push(req);
        if (faults.get(req.action) === "drop") {
          socket.end();
          return;
        }
        const { status, body } = answer(req);
        socket.write(
          `HTTP/1.1 ${status} X\r\nContent-Type: text/xml\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
        );
        socket.end();
      },
    },
  });

  const url = `http://127.0.0.1:${listener.port}`;
  (globalThis as { NEMAR_IAM_API_URL?: string }).NEMAR_IAM_API_URL = url;

  return {
    url,
    requests,
    addUser: (userName, accessKeyIds) => void users.set(userName, new Set(accessKeyIds)),
    hasUser: (userName) => users.has(userName),
    keysOf: (userName) => [...(users.get(userName) ?? [])],
    setFault: (action, fault) => void faults.set(action, fault),
    failKey: (accessKeyId) => void failedKeys.add(accessKeyId),
    clearFaults: () => {
      faults.clear();
      failedKeys.clear();
    },
    stop() {
      listener.stop(true);
      // Left pointing at the closed port, never removed: a later test in this process that
      // reached the IAM code without its own stand-in gets a refused connection, not AWS.
    },
  };
}
