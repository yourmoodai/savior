variable "aws_region" {
  description = "AWS region for the artifact store S3 bucket."
  type        = string
  default     = "us-east-1"
}

variable "github_org" {
  description = "GitHub OIDC owner segment, either the organization name or name@owner_id for immutable subjects."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9-]+(@[1-9][0-9]*)?$", var.github_org))
    error_message = "Use an organization name, optionally followed by @ and the numeric owner ID."
  }
}

variable "bucket_name" {
  description = "Globally unique S3 bucket name for CI artifact caching."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.bucket_name))
    error_message = "bucket_name must be a valid lowercase S3 bucket name."
  }
}

variable "expiration_days" {
  description = "Number of days after which cached objects automatically expire."
  type        = number
  default     = 30

  validation {
    condition     = var.expiration_days >= 1 && var.expiration_days <= 365
    error_message = "expiration_days must be between 1 and 365."
  }
}

variable "abort_incomplete_multipart_upload_days" {
  description = "Days after which incomplete multipart uploads are automatically aborted."
  type        = number
  default     = 1

  validation {
    condition     = var.abort_incomplete_multipart_upload_days >= 1 && var.abort_incomplete_multipart_upload_days <= 7
    error_message = "abort_incomplete_multipart_upload_days must be between 1 and 7."
  }
}

variable "role_name_prefix" {
  description = "IAM role name (or prefix when per-repository roles are enabled)."
  type        = string
  default     = "github-artifact-store"

  validation {
    condition     = can(regex("^[A-Za-z0-9_+=,.@-]{1,64}$", var.role_name_prefix))
    error_message = "role_name_prefix must be a valid IAM role name of at most 64 characters."
  }
}

variable "create_oidc_provider" {
  description = "Set true only if token.actions.githubusercontent.com does not already exist in the AWS account."
  type        = bool
  default     = false
}

variable "repositories" {
  description = "Repository subject segments (name or name@repo_id) for isolated roles. An empty set selects an organization-wide role."
  type        = set(string)
  default     = []

  validation {
    condition = alltrue([
      for repo in var.repositories : can(regex("^[A-Za-z0-9_.-]+(@[1-9][0-9]*)?$", repo))
    ])
    error_message = "Use one repository name per entry, optionally followed by @ and its numeric ID."
  }
  validation {
    condition     = length(distinct([for repo in var.repositories : lower(split("@", repo)[0])])) == length(var.repositories)
    error_message = "Repository names must be unique regardless of capitalization or numeric ID."
  }
}

variable "max_session_duration" {
  description = "Maximum STS session duration in seconds for assumed OIDC roles."
  type        = number
  default     = 3600
}

variable "tags" {
  description = "Additional tags to apply to all managed AWS resources."
  type        = map(string)
  default     = {}
}
