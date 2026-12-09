variable "aws_region" {
  description = "AWS region for the artifact store S3 bucket."
  type        = string
  default     = "us-east-1"
}

variable "github_org" {
  description = "GitHub organization name authorized to assume the OIDC cache role."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9-]+$", var.github_org))
    error_message = "github_org must contain only alphanumeric characters and hyphens."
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
}

variable "create_oidc_provider" {
  description = "Set true only if token.actions.githubusercontent.com does not already exist in the AWS account."
  type        = bool
  default     = false
}

variable "repositories" {
  description = "Optional list of repository names for cryptographic per-repo IAM role isolation. When empty, creates a single org-wide role trusting repo:<github_org>/*."
  type        = set(string)
  default     = []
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
