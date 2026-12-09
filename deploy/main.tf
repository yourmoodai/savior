locals {
  use_per_repo_roles = length(var.repositories) > 0
  repo_subjects      = { for repo in var.repositories : split("@", repo)[0] => repo }
  oidc_provider_arn = (
    var.create_oidc_provider
    ? aws_iam_openid_connect_provider.github[0].arn
    : data.aws_iam_openid_connect_provider.github[0].arn
  )
}

data "aws_iam_openid_connect_provider" "github" {
  count = var.create_oidc_provider ? 0 : 1
  url   = "https://token.actions.githubusercontent.com"
  lifecycle {
    postcondition {
      condition     = contains(self.client_id_list, "sts.amazonaws.com")
      error_message = "The existing GitHub OIDC provider must allow the sts.amazonaws.com audience."
    }
  }
}

resource "aws_iam_openid_connect_provider" "github" {
  count = var.create_oidc_provider ? 1 : 0
  lifecycle {
    prevent_destroy = true
  }

  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1", "1c58a3a8518e8759bf075b76b750d4f2df264fcd"]
}

resource "aws_s3_bucket" "artifact_store" {
  bucket = var.bucket_name
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "artifact_store" {
  bucket = aws_s3_bucket.artifact_store.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "artifact_store" {
  bucket = aws_s3_bucket.artifact_store.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "artifact_store" {
  bucket = aws_s3_bucket.artifact_store.id

  versioning_configuration {
    status = "Disabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "artifact_store" {
  bucket = aws_s3_bucket.artifact_store.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "artifact_store" {
  bucket = aws_s3_bucket.artifact_store.id

  rule {
    id     = "expire-cached-artifacts"
    status = "Enabled"

    filter {}

    expiration {
      days = var.expiration_days
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = var.abort_incomplete_multipart_upload_days
    }
  }
}

# Organization-wide writers must run on main.

data "aws_iam_policy_document" "org_trust" {
  count = local.use_per_repo_roles ? 0 : 1

  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_org}/*:ref:refs/heads/main"]
    }
  }
}

resource "aws_iam_role" "org_artifact_store" {
  count = local.use_per_repo_roles ? 0 : 1

  name                 = var.role_name_prefix
  assume_role_policy   = data.aws_iam_policy_document.org_trust[0].json
  max_session_duration = var.max_session_duration
}

data "aws_iam_policy_document" "org_s3_access" {
  count = local.use_per_repo_roles ? 0 : 1

  statement {
    sid       = "ListArtifactBucket"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.artifact_store.arn]
  }

  statement {
    sid    = "ReadWriteArtifactObjects"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:AbortMultipartUpload",
    ]
    resources = ["${aws_s3_bucket.artifact_store.arn}/*"]
  }
}

resource "aws_iam_role_policy" "org_s3_access" {
  count = local.use_per_repo_roles ? 0 : 1

  name   = "s3-artifact-store"
  role   = aws_iam_role.org_artifact_store[0].id
  policy = data.aws_iam_policy_document.org_s3_access[0].json
}

# --- Mode B (Optional): Per-repository IAM roles with hard prefix isolation ---

data "aws_iam_policy_document" "repo_trust" {
  for_each = local.repo_subjects

  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_org}/${each.value}:ref:refs/heads/main"]
    }
  }
}

resource "aws_iam_role" "repo_artifact_store" {
  for_each = local.repo_subjects

  name                 = "${var.role_name_prefix}-${each.value}"
  assume_role_policy   = data.aws_iam_policy_document.repo_trust[each.key].json
  max_session_duration = var.max_session_duration

  lifecycle {
    precondition {
      condition     = length("${var.role_name_prefix}-${each.value}") <= 64
      error_message = "The complete per-repository IAM role name must fit within 64 characters."
    }
    precondition {
      condition     = strcontains(var.github_org, "@") == strcontains(each.value, "@")
      error_message = "The owner and repository subject segments must both use legacy names or both use immutable IDs."
    }
  }
}

data "aws_iam_policy_document" "repo_s3_access" {
  for_each = local.repo_subjects

  statement {
    sid       = "ListRepoPrefix"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.artifact_store.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["${each.value}/*"]
    }
  }

  statement {
    sid    = "ReadWriteRepoPrefix"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:AbortMultipartUpload",
    ]
    resources = ["${aws_s3_bucket.artifact_store.arn}/${each.value}/*"]
  }
}

resource "aws_iam_role_policy" "repo_s3_access" {
  for_each = local.repo_subjects

  name   = "s3-artifact-store"
  role   = aws_iam_role.repo_artifact_store[each.key].id
  policy = data.aws_iam_policy_document.repo_s3_access[each.key].json
}
