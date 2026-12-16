package com.chuledigita.mobile.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.chuledigita.mobile.ui.components.ChuleTextField
import com.chuledigita.mobile.ui.theme.*

/**
 * SignUp screen preserving the existing 5-field registration form behind
 * mandatory invitation-link validation.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SignUpScreen(
    onSignUpSuccess: () -> Unit,
    onBackToLogin: () -> Unit,
    viewModel: SignUpViewModel = viewModel(factory = SignUpViewModel.Factory)
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val verifiedInvitation by viewModel.verifiedInvitation.collectAsStateWithLifecycle()
    val isLoading = uiState is SignUpUiState.Loading

    var invitationLink by remember { mutableStateOf("") }
    var fullName by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var isPasswordVisible by remember { mutableStateOf(false) }

    val scrollState = rememberScrollState()
    val focusManager = LocalFocusManager.current

    LaunchedEffect(verifiedInvitation) {
        verifiedInvitation?.email?.let { invitedEmail ->
            email = invitedEmail
        }
    }

    LaunchedEffect(uiState) {
        if (uiState is SignUpUiState.Success) {
            onSignUpSuccess()
        }
    }

    Scaffold(
        topBar = {
            Surface(
                color = PureWhiteSurface,
                border = BorderStroke(1.dp, BorderDivider.copy(alpha = 0.5f))
            ) {
                TopAppBar(
                    title = { Text("Create Account", fontWeight = FontWeight.Bold, color = BrandNavy) },
                    navigationIcon = {
                        IconButton(onClick = onBackToLogin) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = "Back",
                                tint = BrandNavy
                            )
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = PureWhiteSurface)
                )
            }
        },
        containerColor = OffWhiteBg
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(
                text = "Join Chule Digital",
                style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.Bold,
                color = BrandNavy
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = if (verifiedInvitation == null) {
                    "ንግድዎን በአንድነት ያስተዳድሩ - Invitation Verification"
                } else {
                    "ንግድዎን በአንድነት ያስተዳድሩ - 5-Field Registration"
                },
                style = MaterialTheme.typography.bodyMedium,
                color = TextSecondary,
                textAlign = TextAlign.Center
            )

            Spacer(modifier = Modifier.height(24.dp))

            // Error Feedback
            if (uiState is SignUpUiState.Error) {
                Surface(
                    color = ErrorColor.copy(alpha = 0.1f),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, ErrorColor.copy(alpha = 0.2f)),
                    modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp)
                ) {
                    Text(
                        text = (uiState as SignUpUiState.Error).message,
                        color = ErrorColor,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(12.dp).fillMaxWidth()
                    )
                }
            }

            if (verifiedInvitation == null) {
                // Step 1: Invitation Link Validation
                ChuleTextField(
                    value = invitationLink,
                    onValueChange = { invitationLink = it },
                    label = "Invitation Link",
                    placeholder = "Paste the complete invitation URL from Super Admin",
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = {
                        focusManager.clearFocus()
                        viewModel.validateInvitation(invitationLink)
                    }),
                    enabled = !isLoading
                )

                Spacer(modifier = Modifier.height(8.dp))

                Text(
                    text = "Only invited family members can create an account. Paste the link shared by the Super Admin to continue.",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary,
                    modifier = Modifier.fillMaxWidth()
                )

                Spacer(modifier = Modifier.height(24.dp))

                Button(
                    onClick = {
                        focusManager.clearFocus()
                        viewModel.validateInvitation(invitationLink)
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(56.dp),
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = EmeraldGreen,
                        contentColor = Color.White
                    ),
                    enabled = !isLoading
                ) {
                    if (isLoading) {
                        CircularProgressIndicator(color = Color.White, modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
                    } else {
                        Text(
                            text = "Continue",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }
            } else {
                // Verified Invitation Banner
                Surface(
                    color = LightMint,
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, EmeraldGreen.copy(alpha = 0.3f)),
                    modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Invitation Verified",
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.Bold,
                                color = EmeraldGreen
                            )
                            Text(
                                text = verifiedInvitation?.maskedEmail ?: email,
                                style = MaterialTheme.typography.bodySmall,
                                color = BrandNavy
                            )
                        }
                        TextButton(
                            onClick = {
                                email = ""
                                viewModel.clearVerifiedInvitation()
                            },
                            enabled = !isLoading
                        ) {
                            Text("Change Link", color = BrandNavy, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }

                // Step 2: Existing 5-Field Registration Form (with locked invited email)
                ChuleTextField(
                    value = fullName,
                    onValueChange = { fullName = it },
                    label = "1. Name",
                    placeholder = "Enter your full name",
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                    keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                    enabled = !isLoading
                )

                Spacer(modifier = Modifier.height(16.dp))

                ChuleTextField(
                    value = phone,
                    onValueChange = { phone = it },
                    label = "2. Phone Number (Optional)",
                    placeholder = "e.g. 0911...",
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone, imeAction = ImeAction.Next),
                    keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                    enabled = !isLoading
                )

                Spacer(modifier = Modifier.height(16.dp))

                ChuleTextField(
                    value = email,
                    onValueChange = { /* Bound to verified invitation */ },
                    label = "3. Google Account Email (Locked to Invitation)",
                    placeholder = "example@gmail.com",
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                    enabled = false
                )

                Spacer(modifier = Modifier.height(16.dp))

                ChuleTextField(
                    value = username,
                    onValueChange = { username = it },
                    label = "4. Username",
                    placeholder = "Choose a unique username",
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                    keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                    enabled = !isLoading
                )

                Spacer(modifier = Modifier.height(16.dp))

                ChuleTextField(
                    value = password,
                    onValueChange = { password = it },
                    label = "5. Password",
                    placeholder = "At least 4 characters",
                    isPassword = true,
                    isPasswordVisible = isPasswordVisible,
                    onVisibilityToggle = { isPasswordVisible = !isPasswordVisible },
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = {
                        focusManager.clearFocus()
                        viewModel.register(
                            fullName = fullName,
                            phone = phone,
                            email = email,
                            username = username,
                            password = password
                        )
                    }),
                    enabled = !isLoading
                )

                Spacer(modifier = Modifier.height(32.dp))

                Button(
                    onClick = {
                        focusManager.clearFocus()
                        viewModel.register(
                            fullName = fullName,
                            phone = phone,
                            email = email,
                            username = username,
                            password = password
                        )
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(56.dp),
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = EmeraldGreen,
                        contentColor = Color.White
                    ),
                    enabled = !isLoading
                ) {
                    if (isLoading) {
                        CircularProgressIndicator(color = Color.White, modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
                    } else {
                        Text(
                            text = "Register Account",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center
            ) {
                Text(
                    text = "Already have an account?",
                    style = MaterialTheme.typography.bodyMedium,
                    color = TextSecondary
                )
                Spacer(modifier = Modifier.width(4.dp))
                TextButton(onClick = onBackToLogin) {
                    Text(
                        text = "Sign In",
                        color = EmeraldGreen,
                        fontWeight = FontWeight.Bold
                    )
                }
            }

            Spacer(modifier = Modifier.height(24.dp))
        }
    }
}
