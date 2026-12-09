mock_provider "aws" {
  mock_data "aws_iam_openid_connect_provider" {
    defaults = { client_id_list = ["sts.amazonaws.com"] }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
}

variables {
  expected_account_id = format("%012d", 0)
  github_org          = "example@123"
  bucket_name         = "example-test-cache"
}

run "org_role" {
  command = plan
  assert {
    condition     = length(aws_iam_role.org_artifact_store) == 1 && length(aws_iam_role.repo_artifact_store) == 0
    error_message = "An empty repository list selects one organization role."
  }
  assert {
    condition = one([
      for c in one(data.aws_iam_policy_document.org_trust[0].statement).condition : c.test == "StringLike" && toset(c.values) == toset(["repo:example@123/*:ref:refs/heads/main"])
      if c.variable == "token.actions.githubusercontent.com:sub"
    ])
    error_message = "Only main branch subjects in the configured organization can write to the shared store."
  }
}

run "immutable_repository" {
  command = plan
  variables {
    repositories = ["project@456"]
  }
  assert {
    condition     = aws_iam_role.repo_artifact_store["project"].name == "github-artifact-store-project@456" && local.repo_subjects["project"] == "project@456"
    error_message = "A recreated repository must receive a distinct physical IAM role."
  }
  assert {
    condition = one([
      for c in one(data.aws_iam_policy_document.repo_trust["project"].statement).condition : c.test == "StringEquals" && toset(c.values) == toset(["repo:example@123/project@456:ref:refs/heads/main"])
      if c.variable == "token.actions.githubusercontent.com:sub"
    ])
    error_message = "The per-repository trust must match the complete immutable main branch subject."
  }
  assert {
    condition = one(flatten([
      for s in data.aws_iam_policy_document.repo_s3_access["project"].statement : [
        for c in s.condition : toset(c.values) == toset(["project@456/*"]) if c.variable == "s3:prefix"
      ]
    ]))
    error_message = "The immutable repository segment identifies its cache prefix."
  }
}

run "reject_wildcard" {
  command = plan
  variables {
    repositories = ["other*"]
  }
  expect_failures = [var.repositories]
}

run "reject_long_role" {
  command = plan
  variables {
    role_name_prefix = "this-prefix-is-valid-on-its-own-but-too-long-with-the-repo"
    repositories     = ["project@456"]
  }
  expect_failures = [aws_iam_role.repo_artifact_store["project"]]
}

run "reject_duplicate_role" {
  command = plan
  variables {
    repositories = ["Project@123", "project@456"]
  }
  expect_failures = [var.repositories]
}

run "reject_adjacent_periods" {
  command = plan
  variables { bucket_name = "ci..cache" }
  expect_failures = [var.bucket_name]
}

run "reject_ip_bucket" {
  command = plan
  variables { bucket_name = "192.168.1.1" }
  expect_failures = [var.bucket_name]
}

run "reject_reserved_bucket" {
  command = plan
  variables { bucket_name = "cache--table-s3" }
  expect_failures = [var.bucket_name]
}
