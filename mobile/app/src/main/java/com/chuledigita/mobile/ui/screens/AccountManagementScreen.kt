package com.chuledigita.mobile.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import com.chuledigita.mobile.data.remote.model.AccountAuditLogDto
import com.chuledigita.mobile.data.remote.model.InvitationDto
import com.chuledigita.mobile.data.remote.model.UserDto
import com.chuledigita.mobile.ui.components.ChuleTextField
import com.chuledigita.mobile.ui.components.MainScaffold
import com.chuledigita.mobile.ui.theme.*

@Composable
fun AccountManagementScreen(
    navController: NavHostController,
    onLogout: () -> Unit = {},
    viewModel: AccountManagementViewModel = viewModel(factory = AccountManagementViewModel.Factory)
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val clipboardManager = LocalClipboardManager.current

    var inviteEmail by remember { mutableStateOf("") }
    var copiedNotice by remember { mutableStateOf(false) }
    var deleteTarget by remember { mutableStateOf<UserDto?>(null) }
    var deleteConfirmUsername by remember { mutableStateOf("") }

    val filteredInvitations = remember(uiState.invitations, uiState.selectedFilter) {
        if (uiState.selectedFilter == "ALL") {
            uiState.invitations
        } else {
            uiState.invitations.filter { it.status == uiState.selectedFilter }
        }
    }

    MainScaffold(
        navController = navController,
        title = "Account Management",
        onLogout = onLogout,
        showBottomBar = false
    ) { paddingValues ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .background(OffWhiteBg)
                .padding(paddingValues),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            if (uiState.isLoading) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 12.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            CircularProgressIndicator(
                                color = EmeraldGreen,
                                modifier = Modifier.size(20.dp),
                                strokeWidth = 2.dp
                            )
                            Text(
                                text = "Loading account management...",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextSecondary
                            )
                        }
                    }
                }
            }

            if (!uiState.errorMessage.isNullOrBlank()) {
                item {
                    Surface(
                        color = ErrorColor.copy(alpha = 0.1f),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, ErrorColor.copy(alpha = 0.3f)),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = uiState.errorMessage ?: "",
                            color = ErrorColor,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(12.dp)
                        )
                    }
                }
            }

            if (!uiState.successMessage.isNullOrBlank()) {
                item {
                    Surface(
                        color = LightMint,
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, EmeraldGreen.copy(alpha = 0.3f)),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = uiState.successMessage ?: "",
                            color = EmeraldGreen,
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(12.dp)
                        )
                    }
                }
            }

            // Invite Member Card
            item {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = PureWhiteSurface,
                    border = BorderStroke(1.dp, BorderDivider),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text(
                            text = "Invite Member",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            color = BrandNavy
                        )
                        Text(
                            text = "Enter the member's email to generate a 24-hour single-use invitation link.",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary
                        )

                        ChuleTextField(
                            value = inviteEmail,
                            onValueChange = { inviteEmail = it },
                            label = "Invited Email",
                            placeholder = "member@gmail.com",
                            enabled = !uiState.isSubmitting
                        )

                        Button(
                            onClick = {
                                copiedNotice = false
                                viewModel.createInvitation(inviteEmail)
                                inviteEmail = ""
                            },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = EmeraldGreen,
                                contentColor = Color.White
                            ),
                            enabled = !uiState.isSubmitting
                        ) {
                            Text(
                                text = if (uiState.isSubmitting) "Generating..." else "Generate Invitation",
                                fontWeight = FontWeight.Bold
                            )
                        }

                        uiState.generatedInvite?.let { generated ->
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = LightMint,
                                border = BorderStroke(1.dp, EmeraldGreen.copy(alpha = 0.3f)),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Column(
                                    modifier = Modifier.padding(12.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    Text(
                                        text = "Invitation Link (${generated.invitation.status})",
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = FontWeight.Bold,
                                        color = EmeraldGreen
                                    )
                                    Text(
                                        text = generated.invitationUrl,
                                        style = MaterialTheme.typography.bodySmall.copy(
                                            fontFamily = FontFamily.Monospace
                                        ),
                                        color = BrandNavy
                                    )
                                    Text(
                                        text = "Expires: ${generated.invitation.expiresAt ?: "24h"}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = TextSecondary
                                    )
                                    OutlinedButton(
                                        onClick = {
                                            clipboardManager.setText(AnnotatedString(generated.invitationUrl))
                                            copiedNotice = true
                                        },
                                        shape = RoundedCornerShape(10.dp)
                                    ) {
                                        Icon(
                                            imageVector = Icons.Outlined.ContentCopy,
                                            contentDescription = null,
                                            modifier = Modifier.size(16.dp)
                                        )
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(if (copiedNotice) "Copied!" else "Copy Invitation Link")
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Invitations Section
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "Invitations",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = BrandNavy
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        listOf("ALL", "PENDING", "ACCEPTED", "EXPIRED", "REVOKED").forEach { status ->
                            FilterChip(
                                selected = uiState.selectedFilter == status,
                                onClick = { viewModel.setFilter(status) },
                                label = { Text(status) }
                            )
                        }
                    }
                }
            }

            if (filteredInvitations.isEmpty()) {
                item {
                    Text(
                        text = "No invitations in this category.",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                }
            } else {
                items(filteredInvitations, key = { "inv-${it.id}" }) { inv ->
                    InvitationRowCard(
                        invitation = inv,
                        isBusy = uiState.isSubmitting,
                        onRevoke = { viewModel.revokeInvitation(inv.id) }
                    )
                }
            }

            // Members Section
            item {
                Text(
                    text = "Family Members",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = BrandNavy
                )
            }

            if (uiState.members.isEmpty() && !uiState.isLoading) {
                item {
                    Text(
                        text = "No family members found.",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                }
            } else {
                items(uiState.members, key = { "mem-${it.id}" }) { member ->
                    MemberRowCard(
                        member = member,
                        isBusy = uiState.isSubmitting,
                        onSuspend = { viewModel.suspendMember(member.id) },
                        onReactivate = { viewModel.reactivateMember(member.id) },
                        onDeleteRequest = {
                            deleteTarget = member
                            deleteConfirmUsername = ""
                        }
                    )
                }
            }

            // Account Activity Section
            item {
                Text(
                    text = "Account Activity",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = BrandNavy
                )
            }

            if (uiState.activityLogs.isEmpty()) {
                item {
                    Text(
                        text = "No account activity recorded yet.",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                }
            } else {
                items(uiState.activityLogs, key = { "act-${it.id}" }) { log ->
                    ActivityAuditCard(log)
                }
            }
        }

        deleteTarget?.let { target ->
            val targetUsername = target.username ?: ""
            AlertDialog(
                onDismissRequest = {
                    if (!uiState.isSubmitting) {
                        deleteTarget = null
                        deleteConfirmUsername = ""
                    }
                },
                title = {
                    Text(
                        text = "Permanently Delete Account",
                        fontWeight = FontWeight.Bold,
                        color = ErrorColor
                    )
                },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            text = "You are about to permanently delete ${target.fullName ?: targetUsername} (@$targetUsername). This cannot be undone and permanently removes their credentials and personal information.",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextPrimary
                        )
                        Text(
                            text = "Historical business records (customers, orders, financial movements, notes) and audit logs will remain preserved.",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary
                        )
                        ChuleTextField(
                            value = deleteConfirmUsername,
                            onValueChange = { deleteConfirmUsername = it },
                            label = "Type \"$targetUsername\" to confirm",
                            placeholder = targetUsername,
                            enabled = !uiState.isSubmitting
                        )
                    }
                },
                confirmButton = {
                    Button(
                        onClick = {
                            viewModel.deleteMember(target.id, targetUsername, deleteConfirmUsername)
                            deleteTarget = null
                            deleteConfirmUsername = ""
                        },
                        enabled = !uiState.isSubmitting &&
                            targetUsername.isNotBlank() &&
                            deleteConfirmUsername.trim() == targetUsername,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = ErrorColor,
                            contentColor = Color.White
                        )
                    ) {
                        Text(if (uiState.isSubmitting) "Deleting..." else "Permanently Delete")
                    }
                },
                dismissButton = {
                    TextButton(
                        onClick = {
                            deleteTarget = null
                            deleteConfirmUsername = ""
                        },
                        enabled = !uiState.isSubmitting
                    ) {
                        Text("Cancel")
                    }
                }
            )
        }
    }
}

@Composable
private fun InvitationRowCard(
    invitation: InvitationDto,
    isBusy: Boolean,
    onRevoke: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = PureWhiteSurface,
        border = BorderStroke(1.dp, BorderDivider),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = invitation.email,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Bold,
                    color = BrandNavy
                )
                StatusPill(invitation.status)
            }
            Text(
                text = "Created: ${invitation.createdAt ?: "—"}",
                style = MaterialTheme.typography.labelSmall,
                color = TextSecondary
            )
            Text(
                text = "Expires: ${invitation.expiresAt ?: "—"}",
                style = MaterialTheme.typography.labelSmall,
                color = TextSecondary
            )
            if (!invitation.acceptedAt.isNullOrBlank()) {
                Text(
                    text = "Accepted: ${invitation.acceptedAt}",
                    style = MaterialTheme.typography.labelSmall,
                    color = EmeraldGreen
                )
            }
            if (invitation.status == "PENDING") {
                OutlinedButton(
                    onClick = onRevoke,
                    enabled = !isBusy,
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = ErrorColor),
                    border = BorderStroke(1.dp, ErrorColor.copy(alpha = 0.5f)),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Text("Revoke Invitation")
                }
            }
        }
    }
}

@Composable
private fun MemberRowCard(
    member: UserDto,
    isBusy: Boolean,
    onSuspend: () -> Unit,
    onReactivate: () -> Unit,
    onDeleteRequest: () -> Unit
) {
    val isSuperAdmin = member.accountRole == "SUPER_ADMIN"
    val isActive = member.isUserActive

    Surface(
        shape = RoundedCornerShape(14.dp),
        color = PureWhiteSurface,
        border = BorderStroke(1.dp, BorderDivider),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = member.fullName ?: member.username ?: "Member",
                        style = MaterialTheme.typography.bodyLarge,
                        fontWeight = FontWeight.Bold,
                        color = BrandNavy
                    )
                    Text(
                        text = "@${member.username ?: ""} • ${member.email ?: "No email"}",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                }
                StatusPill(if (isActive) "ACTIVE" else "SUSPENDED")
            }

            Text(
                text = "Role: ${member.accountRole ?: "NORMAL_MEMBER"} • Created: ${member.createdAt ?: "—"}",
                style = MaterialTheme.typography.labelSmall,
                color = TextSecondary
            )

            if (!isSuperAdmin) {
                if (isActive) {
                    OutlinedButton(
                        onClick = onSuspend,
                        enabled = !isBusy,
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = ErrorColor),
                        border = BorderStroke(1.dp, ErrorColor.copy(alpha = 0.5f)),
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Text("Suspend Member")
                    }
                } else {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Button(
                            onClick = onReactivate,
                            enabled = !isBusy,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = EmeraldGreen,
                                contentColor = Color.White
                            ),
                            shape = RoundedCornerShape(10.dp)
                        ) {
                            Text("Reactivate")
                        }
                        if ((member.accountRole ?: "NORMAL_MEMBER") == "NORMAL_MEMBER") {
                            OutlinedButton(
                                onClick = onDeleteRequest,
                                enabled = !isBusy,
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = ErrorColor),
                                border = BorderStroke(1.dp, ErrorColor.copy(alpha = 0.5f)),
                                shape = RoundedCornerShape(10.dp)
                            ) {
                                Text("Delete Account")
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ActivityAuditCard(log: AccountAuditLogDto) {
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = PureWhiteSurface,
        border = BorderStroke(1.dp, BorderDivider),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(
                text = log.action,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Bold,
                color = BrandNavy
            )
            Text(
                text = "Actor: ${log.actorName ?: log.actorUsername ?: "System"} • Target: ${log.targetName ?: log.targetUsername ?: "—"}",
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )
            Text(
                text = log.createdAt ?: "",
                style = MaterialTheme.typography.labelSmall,
                color = TextSecondary
            )
        }
    }
}

@Composable
private fun StatusPill(status: String) {
    val bgColor = when (status) {
        "ACCEPTED", "ACTIVE" -> LightMint
        "REVOKED", "SUSPENDED" -> ErrorColor.copy(alpha = 0.12f)
        else -> BorderDivider.copy(alpha = 0.4f)
    }
    val textColor = when (status) {
        "ACCEPTED", "ACTIVE" -> EmeraldGreen
        "REVOKED", "SUSPENDED" -> ErrorColor
        else -> BrandNavy
    }
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = bgColor
    ) {
        Text(
            text = status,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
            color = textColor,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
        )
    }
}
