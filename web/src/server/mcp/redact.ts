import "server-only";

import type { EmployeeDetail } from "@/contracts/employee";
import type { LeaveRequest } from "@/contracts/leave";
import type {
  McpEmployee,
  McpLeaveRequest,
  McpTokenGrant,
} from "@/contracts/mcp";

// PII minimisation (ADR-0010 section 7). The only two places that turn a
// service DTO into what leaves for the assistant vendor. Fields are listed
// explicitly (no spread) so a field added to EmployeeDetail or LeaveRequest
// later is not sent until someone decides it should be.

/** Employee over MCP: PII under `pii` (null without the scope), placeholder email null. */
export function toMcpEmployee(
  e: EmployeeDetail,
  grant: McpTokenGrant,
): McpEmployee {
  return {
    id: e.id,
    firstName: e.firstName,
    middleName: e.middleName,
    lastName: e.lastName,
    fullName: e.fullName,
    department: e.department,
    position: e.position,
    employmentType: e.employmentType,
    hireDate: e.hireDate,
    employeeNumber: e.employeeNumber,
    country: e.country,
    homeTown: e.homeTown,
    email: e.emailIsPlaceholder ? null : e.email,
    username: e.username,
    status: e.status,
    terminatedAt: e.terminatedAt,
    createdAt: e.createdAt,
    pii: grant.pii
      ? {
          dateOfBirth: e.dateOfBirth,
          contactNo: e.contactNo,
          gender: e.gender,
          maritalStatus: e.maritalStatus,
        }
      : null,
  };
}

/** Leave request over MCP: `reason` under `pii` (null without the scope). */
export function toMcpLeaveRequest(
  r: LeaveRequest,
  grant: McpTokenGrant,
): McpLeaveRequest {
  return {
    id: r.id,
    employee: r.employee,
    leaveType: r.leaveType,
    startDate: r.startDate,
    endDate: r.endDate,
    status: r.status,
    seenByEmployee: r.seenByEmployee,
    createdAt: r.createdAt,
    decidedAt: r.decidedAt,
    selfApproved: r.selfApproved,
    pii: grant.pii ? { reason: r.reason } : null,
  };
}
